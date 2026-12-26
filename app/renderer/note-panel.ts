// One dockview panel = one note: an editor over a text file. The pane has no slot in tetherd; its identity is the file
// (pane params, app/shared/notes.ts) and its text lives only on disk. The file's buffer is always Monaco's text model,
// shared by uri between the tabs on one file; what draws it depends on the language Monaco gives the file:
//   - markdown: the markdown editor (app/renderer/md-editor, CodeMirror) is the view, one per tab, and mirrors the model
//     both ways by ranges (typing → model edits; any other change of the model → the editor's external edit). No Monaco
//     editor is attached to such a model;
//   - anything else: a Monaco editor (app/renderer/monaco.ts) on the model.
// Everything below about the file (saving, conflicts, rename) works on the model and does not know which view draws it:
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
import type { ContextMenuEntry, ContextMenuRow } from './ext-api.ts'
import { setIcon } from './icons.ts'
import { installNoteLinkMenu } from './monaco-links.ts'
import { applySchemeTheme, colorizeSpans, defineTheme, type Editor, languageIdFor, monaco, THEME_NAME, type ViewState, watchSchemeSwitch } from './monaco.ts'
import { lineTokensFromSpans } from './md-editor/code-tokens.ts'
import { focusIfStillActive, followActive } from './focus-follow.ts'
import { chordFromLabel, EDITOR_GROUP, editorCommandId } from './note-rules.ts'
import { notePending, settleNote, type NoteWorkState } from './note-work.ts'
import type { PaneWork, PendingItem } from './pane-work.ts'
import { terminalFontOptions, type TerminalAppearance } from '../shared/terminal-theme.ts'
import type { ColorScheme } from '../shared/theme.ts'
import type { NoteRead, NoteWritten } from '../shared/api.ts'
import type { LineColumn } from '../shared/file-open.ts'
import { externalChangeAction, isMarkdownView, nextNoteMode, NOTE_RICH_WIDTH_PX, noteModesFor, noteOutlineForm, noteParams, noteTitle, type CodeMode, type ModeSwitcherPlace, type NoteMode, type NoteOutlineShape, type NoteOutlineSide, type NoteRichFont, type NoteRichWidth, type NoteView } from '../shared/notes.ts'
import { effectivePrefs, NOTE_PREFS, tabDiffers, type NotePrefId, type NotePrefOverrides, type NotePrefs } from '../shared/note-prefs.ts'
import { createMarkdownEditor, type MdAppearance, type MdChange, type MdEditor } from './md-editor/editor.ts'
import { noteMdLinks } from './note-md-links.ts'
import { countWords, NoteStrip } from './note-strip.ts'
import { NoteFind, type FindProvider } from './note-find.ts'
import { NoteLanguageBox } from './note-language.ts'
import { NoteOutline } from './note-outline.ts'
import { NotePrefsBox, type NotePrefsState } from './note-prefs-box.ts'

/** How long after the last keystroke the text is written. */
export const NOTE_SAVE_DEBOUNCE_MS = 300
/** How often, at most, the view state is handed to the host while the cursor moves. */
const VIEW_THROTTLE_MS = 250
/** For how long after loading the saved view is applied again on every layout (a viewport that was not final yet). */
const VIEW_SETTLE_MS = 3000
/** After a scroll that came from the preview, the editor's own scroll events count as its echo for this long. */
const SYNC_ECHO_MS = 160
/** The strip's word count waits for this pause in typing (counting is a pass over the whole text). */
const WORD_COUNT_DELAY_MS = 400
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
  askConflict(panel: NotePanel): Promise<'keep' | 'reload' | 'both' | undefined>
  /** The answer `both`: `text` becomes a new file beside the note, which then shows the disk's. Only a host that offers the answer has it. */
  keepBeside?(panel: NotePanel, text: string): Promise<{ ok: true } | { ok: false; message: string }>
  /**
   * The missing file of this note is one of those that go between machines: the note says so, instead of being an empty one.
   * `removed`: it was there, and was removed on some machine. Never rejects.
   */
  awaits?(panel: NotePanel): Promise<'removed' | 'waiting'> | undefined
  /** "Salvar como…" did not happen: tells the person why; resolves when it was read. */
  saveAsFailed(reason: string): Promise<void>
  /** The text in the editor changed, finished loading, or the editor went away: a preview of the file follows. */
  onSourceChange(panel: NotePanel): void
  /** The editor scrolled by the person (not echoing a preview's scroll): a preview of the file follows. */
  onScroll(panel: NotePanel): void
  /** The "⋮" of the strip's action bar: `all` (the bar's rows, then the pane's menu: barMenuRows), or the `rows` of a pinned group; on the bar's surface, without the strip of pins. */
  onBarMenu(id: string, x: number, y: number, opener: HTMLElement, all: ContextMenuEntry[], rows?: ContextMenuRow[]): void
  /** The rows of the pane's tab menu (the extension's `ui.panes.tabMenuEntries`): the strip's bar and its "⋮" list them after their own. */
  tabEntries(id: string): ContextMenuEntry[]
  /** The note now lives at another path (renamed or saved as). */
  onPathChange(panel: NotePanel, from: string): void
  /** The mode a markdown note opens in when its tab has none of its own (settings.json `extensions.note.markdownOpenIn`). */
  getMarkdownMode(): NoteMode
  /** The mode a file Monaco draws opens in when its tab has none of its own (settings.json `extensions.note.openIn`). */
  getCodeMode(): CodeMode
  /** Where the mode switcher goes (settings.json `extensions.note.modeSwitcher`). */
  getModeSwitcher(): ModeSwitcherPlace
  /** How a markdown note shows its outline when its tab has no shape of its own (settings.json `extensions.note.outline`). */
  getOutline(): NoteOutlineShape
  /** The side of the outline column when its tab has none of its own (settings.json `extensions.note.outlineSide`). */
  getOutlineSide(): NoteOutlineSide
  /** Bigger headings in the formatted mode when the tab has no choice of its own (settings.json `extensions.note.bigHeadings`). */
  getBigHeadings(): boolean
  /** The font of the rich mode's text when the tab has none of its own (settings.json `extensions.note.richFont`). */
  getRichFont(): NoteRichFont
  /** The width of the rich mode's text when the tab has none of its own (settings.json `extensions.note.richWidth`). */
  getRichWidth(): NoteRichWidth
  /** Whether the rich text shrinks to a narrow tab when the tab has no choice of its own (settings.json `extensions.note.fitNarrow`). */
  getFitNarrow(): boolean
  /** Whether the rich mode shows the frontmatter block collapsed when the tab has no choice of its own (settings.json `extensions.note.collapseFrontmatter`). */
  getCollapseFrontmatter(): boolean
}

/** The markdown editor's look for the app's appearance (the terminal font, as the Monaco editor uses it). */
function mdAppearance(appearance: TerminalAppearance): MdAppearance {
  const font = terminalFontOptions(appearance)
  return { fontFamily: font.fontFamily, fontSize: font.fontSize, fontWeight: font.fontWeight, lineHeight: font.lineHeight, ligatures: appearance.ligatures }
}

/** Monaco's `EndOfLinePreference.LF`: the model's text with "\n" breaks, as the markdown editor holds it. */
const EOL_LF = 1 as monaco.editor.EndOfLinePreference.LF

/**
 * The model position of an offset of the markdown editor's text. The editor counts every line break as one character;
 * the model counts its own EOL ("\r\n" in a CRLF file: two), so each break before the position adds one.
 */
function modelPositionOf(model: monaco.editor.ITextModel, offset: number): monaco.IPosition {
  const extra = model.getEOL().length - 1
  if (extra === 0) return model.getPositionAt(offset)
  // The editor's offset of the start of line n; the last line starting at or before `offset` holds it.
  const lineStart = (n: number): number => model.getOffsetAt({ lineNumber: n, column: 1 }) - (n - 1) * extra
  let lo = 1, hi = model.getLineCount()
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (lineStart(mid) <= offset) lo = mid
    else hi = mid - 1
  }
  return { lineNumber: lo, column: Math.min(offset - lineStart(lo) + 1, model.getLineMaxColumn(lo)) }
}

/**
 * The smallest run of whole lines that turns `a` into `b`: [from, to) in `a` and what replaces it. Whole lines keep a
 * "\r\n" pair together, and the cursor on an untouched line stays where it is.
 */
function changedLines(a: string, b: string): { from: number; to: number; insert: string } | undefined {
  if (a === b) return undefined
  const max = Math.min(a.length, b.length)
  let p = 0
  while (p < max && a.charCodeAt(p) === b.charCodeAt(p)) p++
  let s = 0
  while (s < max - p && a.charCodeAt(a.length - 1 - s) === b.charCodeAt(b.length - 1 - s)) s++
  p = p === 0 ? 0 : a.lastIndexOf('\n', p - 1) + 1
  const end = a.length - s
  if (end > 0 && end < a.length && a[end - 1] !== '\n') {
    const nl = a.indexOf('\n', end)
    s = nl < 0 ? 0 : a.length - (nl + 1)
  }
  return { from: p, to: a.length - s, insert: b.slice(p, b.length - s) }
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

type ConflictChoice = 'keep' | 'reload' | 'both' | undefined

/** True while a disk reload is applied to the shared model: the markdown views mirroring it flash the changed lines. */
let diskReloading = false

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

/** What the extension has to say over a note, with what the person can do about it (`setBand`). */
export interface NoteBandView {
  /** The same key is the same thing said: its buttons are not drawn again under the person's hand. */
  key: string
  title: string
  text: string
  /** A run that rejects shows its words in the band; meanwhile no button works. */
  buttons: readonly { label: string; run(): void | Promise<void> }[]
}

interface NoticeRow { row: HTMLElement; /** Its buttons. */ acts: HTMLElement; show(title: string, text: string): void; hide(): void }

/** A row above the editor, hidden until it has something to say. */
function noticeRow(kind: string): NoticeRow {
  const row = document.createElement('div'); row.className = 'note-notice'; row.dataset.notice = kind; row.hidden = true
  const ic = document.createElement('span'); ic.className = 'i'
  setIcon(ic, 'warning')
  const body = document.createElement('div'); body.className = 'body'
  const heading = document.createElement('h3')
  const message = document.createElement('p')
  body.append(heading, message)
  const acts = document.createElement('div'); acts.className = 'acts'
  row.append(ic, body, acts)
  return {
    row, acts,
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
  /** The Monaco editor, for a file that is not markdown (undefined for a markdown note: see `md`). */
  editor: Editor | undefined
  /** The markdown editor of a markdown note, built once its text is read (its undo history starts at the file's text). */
  md: MdEditor | undefined
  /** This tab's own mode (undefined: follows the general setting). Persisted in the pane params. */
  modeOverride: NoteMode | undefined
  /** The row over the editor: the file, the counters, the language and the mode switcher. */
  readonly strip: NoteStrip
  private countTimer: ReturnType<typeof setTimeout> | undefined
  private model: monaco.editor.ITextModel | undefined
  /** The model is being changed by this tab's own typing: its change event is not mirrored back into this tab's editor. */
  private mirroring = false
  /** This tab's subscription to its model (markdown notes). */
  private modelSub: { dispose(): void } | undefined
  /** What the view (Monaco editor or markdown editor) registered: goes with the view. */
  private readonly viewDisposers: Array<{ dispose(): void }> = []
  private api: DockviewPanelApi | undefined
  private readonly host: NoteHost
  private readonly langBox: NoteLanguageBox
  /** The "Nesta guia" box: this tab's own preferences over the general ones (note-prefs-box.ts). */
  readonly prefsBox: NotePrefsBox
  /** The markdown note's outline: a box under the strip or a column beside the editor (note-outline.ts). */
  readonly outline: NoteOutline
  /** The find bar over the markdown editor's top right corner (note-find.ts); its query lives as long as the tab. */
  readonly find: NoteFind
  /** This tab's own outline shape and side (undefined: the general settings). Kept in the pane params. */
  outlineOverride: NoteOutlineShape | undefined
  outlineSideOverride: NoteOutlineSide | undefined
  /** This tab's own look of the markdown modes (undefined: the general settings). Kept in the pane params. */
  bigHeadingsOverride: boolean | undefined
  richFontOverride: NoteRichFont | undefined
  richWidthOverride: NoteRichWidth | undefined
  fitNarrowOverride: boolean | undefined
  collapseFrontmatterOverride: boolean | undefined
  /** The pane's width as last measured (undefined until measured): a narrow pane gets the outline as a box. */
  private paneWidth: number | undefined
  /** The markdown editor's cursor line (1-based), for the outline's marked section. */
  private cursorLine = 1
  /** The row under the strip: the editor and, beside it, the outline's column. */
  private readonly body: HTMLElement
  /** This tab's own language (Monaco id); undefined: the file name decides. Kept in the pane params. */
  langOverride: string | undefined
  /** The subscription to the model's language (the model is shared by the tabs of one file). */
  private langSub: { dispose(): void } | undefined
  /** This tab is the one changing the model's language: its own listener stays quiet. */
  private changingLanguage = false
  private readonly editorHost: HTMLElement
  /** The card over the editor. */
  private readonly state: { root: HTMLElement; icon: HTMLElement; title: HTMLElement; text: HTMLElement; retry: HTMLButtonElement; begin: HTMLButtonElement }
  /** The rows above the editor. */
  private readonly notices: { conflict: NoticeRow; failure: NoticeRow; band: NoticeRow }
  private bandKey: string | undefined
  private bandButtons: HTMLButtonElement[] = []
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
  /** The file is missing and the host awaits it (`NoteHost.awaits`): a card says so and nothing is written. */
  private awaiting = false
  /** The person chose to begin a note where the file is missing: an empty one, with no card. */
  private began = false
  /** Shown as an empty note because the file was missing. */
  private fromNothing = false
  /** Asked to look for the file again while it was being read. */
  private lookAgain = false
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
    retry.addEventListener('click', () => { void this.whenRead() })
    const begin = document.createElement('button'); begin.type = 'button'; begin.hidden = true
    begin.textContent = 'Começar uma nota aqui'
    begin.addEventListener('click', () => { this.began = true; void this.awaitedChanged() })
    card.append(ic, title, text, retry, begin)
    root.append(card)
    this.state = { root, icon: ic, title, text, retry, begin }
    const notices = document.createElement('div'); notices.className = 'note-notices'
    notices.setAttribute('role', 'status')
    this.notices = { conflict: noticeRow('conflict'), failure: noticeRow('failure'), band: noticeRow('band') }
    const resolve = document.createElement('button'); resolve.type = 'button'
    resolve.textContent = 'Resolver'
    resolve.addEventListener('click', () => { void this.resolveConflict() })
    this.notices.conflict.acts.append(resolve)
    notices.append(this.notices.conflict.row, this.notices.failure.row, this.notices.band.row)
    this.strip = new NoteStrip({ setMode: mode => this.setMode(mode), focusEditor: () => this.focus(), openLanguage: () => this.openLanguageBox(), togglePrefs: () => this.togglePrefsBox(), toggleOutline: () => this.toggleOutline(), openBarMenu: (x, y, opener, all, rows) => { if (this.api) this.host.onBarMenu(this.api.id, x, y, opener, all, rows) }, tabEntries: () => this.api ? this.host.tabEntries(this.api.id) : [], prefsState: () => this.prefsState(), setPref: (id, value) => this.setPrefOverride(id, value as never) })
    this.langBox = new NoteLanguageBox({ choose: id => this.setLanguage(id), closed: () => this.focus() })
    this.prefsBox = new NotePrefsBox({
      state: () => this.prefsState(),
      set: (id, value) => this.setPrefOverride(id, value as never),
      reset: id => this.setPrefOverride(id, undefined),
      resetAll: () => this.resetPrefs(),
      closed: () => this.focus(),
    })
    this.outline = new NoteOutline({
      headings: () => this.md?.headings() ?? [],
      cursorLine: () => this.cursorLine,
      goTo: line => this.goToLine(line),
      focusEditor: () => this.focus(),
      toggleDock: () => this.toggleOutlineDock(),
      shownChanged: shown => { this.strip.setOutlineShown(shown); this.element.classList.toggle('with-outline-box', shown && !this.outline.docked) },
    })
    this.find = new NoteFind({ provider: () => this.findProvider(), focusEditor: () => this.focus() })
    this.editorHost.append(this.find.root)
    this.body = document.createElement('div')
    this.body.className = 'note-body'
    this.body.append(this.editorHost, this.outline.root)
    this.element.append(this.strip.root, notices, this.body, this.strip.foot, this.langBox.root, this.prefsBox.root, root)
    // The pane's width decides whether the outline's column fits (a narrow pane gets the box).
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(entries => { const w = entries[0]?.contentRect.width; if (w) this.paneWidthChanged(w) })
      observer.observe(this.element)
      this.disposers.push({ dispose: () => observer.disconnect() })
    }
    // A wheel turn is the person taking over the scroll: the saved view stops being re-applied.
    this.editorHost.addEventListener('wheel', () => { this.pendingView = undefined }, { passive: true })
  }

  init(params: GroupPanelPartInitParameters): void {
    this.api = params.api
    this.strip.paneChanged()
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
    this.modeOverride = note.mode
    this.langOverride = note.lang
    this.outlineOverride = note.outline
    this.outlineSideOverride = note.outlineSide
    this.bigHeadingsOverride = note.bigHeadings
    this.richFontOverride = note.richFont
    this.richWidthOverride = note.richWidth
    this.fitNarrowOverride = note.fitNarrow
    this.collapseFrontmatterOverride = note.collapseFrontmatter
    this.initialView = note.view
    this.strip.setFile(this.path)
    this.createEditor()
    this.disposers.push(followActive(params.api, () => this.focus()))
    void this.whenRead()
  }

  private createEditor(): void {
    const uri = monaco.Uri.file(this.path)
    // No language named: Monaco takes it from the file's extension (markdown for notes, the type for files Quick Open opens).
    this.model = monaco.editor.getModel(uri) ?? monaco.editor.createModel('', undefined, uri)
    this.file = noteFileOf(this.model)
    this.file.panels.add(this)
    this.applyLanguageOverride()
    this.watchLanguage()
    // A markdown note's editor is built by `load`, over the text read.
    if (!this.isMarkdown) this.createMonaco(this.model)
  }

  /** The file is markdown (by its extension, as Monaco names the model's language): the markdown editor draws it. */
  get isMarkdown(): boolean { return this.model?.getLanguageId() === 'markdown' }

  private createMonaco(model: monaco.editor.ITextModel): void {
    const appearance = this.host.getAppearance()
    const font = terminalFontOptions(appearance)
    const theme = defineTheme(this.host.getScheme())
    this.editor = monaco.editor.create(this.editorHost, {
      model,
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
    if (model.getLanguageId() === 'json') {
      editor.updateOptions({ quickSuggestions: { strings: true, other: true, comments: false }, suggestOnTriggerCharacters: true, acceptSuggestionOnEnter: 'on', tabCompletion: 'on' })
    }
    // Right click on a link: the link's rows on top of the editor's menu (monaco-links.ts).
    installNoteLinkMenu(editor, () => this.path.replace(/[\\/][^\\/]*$/, ''))
    // VS Code's Alt+Z, which Monaco alone does not ship.
    editor.addAction({
      id: 'tether.toggleWordWrap', label: 'Alternar quebra de linha', keybindings: [monaco.KeyMod.Alt | monaco.KeyCode.KeyZ],
      run: () => this.host.toggleWordWrap(),
    })
    this.viewDisposers.push(
      editor.onDidChangeModelContent(() => this.contentChanged()),
      editor.onDidChangeCursorSelection(e => { if (e.reason === monaco.editor.CursorChangeReason.Explicit) this.pendingView = undefined; this.scheduleView(); this.countMonacoPosition() }),
      editor.onDidScrollChange(() => { this.scheduleView(); this.scrolled() }),
      editor.onDidChangeHiddenAreas(() => this.scheduleView()),
      // The restored scroll is clamped to the viewport the editor had at the time (a tab still hidden, a window
      // the OS resizes right after): the saved view is applied again on the layouts that follow, for a moment.
      editor.onDidLayoutChange(() => this.reapplyPendingView()),
      editor.onDidFocusEditorWidget(() => this.focusChanged(true)),
      editor.onDidBlurEditorWidget(() => this.focusChanged(false)),
    )
    this.applyMode()
  }

  /** The text of the model changed (typed, loaded, reloaded, replaced by another tab or by a search). */
  private contentChanged(): void {
    this.revision++
    this.pendingView = undefined
    this.scheduleSave()
    this.scheduleView()
    this.syncDirty()
    this.scheduleWordCount()
    if (this.loaded) this.host.onSourceChange(this)
  }

  /** The strip's word count, after a pause in typing: one pass over the text per pause, never one per keystroke. */
  private scheduleWordCount(): void {
    if (this.countTimer) clearTimeout(this.countTimer)
    this.countTimer = setTimeout(() => {
      this.countTimer = undefined
      if (!this.disposed && this.model) this.strip.setWords(countWords(this.model.getValue()))
    }, WORD_COUNT_DELAY_MS)
  }

  /** The Monaco cursor and how many characters its selections hold (by offsets: no text is copied). */
  private countMonacoPosition(): void {
    const editor = this.editor, model = this.model
    const pos = editor?.getPosition()
    if (!editor || !model || !pos) return
    // A CRLF break counts as one character, as the markdown editor counts it.
    const extra = model.getEOL().length - 1
    let selected = 0
    for (const s of editor.getSelections() ?? []) {
      selected += model.getOffsetAt({ lineNumber: s.endLineNumber, column: s.endColumn }) - model.getOffsetAt({ lineNumber: s.startLineNumber, column: s.startColumn }) - (s.endLineNumber - s.startLineNumber) * extra
    }
    this.strip.setPosition(pos.lineNumber, pos.column, selected)
  }

  private focusChanged(focused: boolean): void {
    this.focused = focused
    if (!focused) this.flushView()
    this.host.onFocus(this, focused)
  }

  // ---------- the markdown editor, a view of the model ----------

  /** Builds the markdown editor over the model's text and starts mirroring (the note was read). */
  private createMd(): void {
    const model = this.model
    if (this.md || !model) return
    this.md = createMarkdownEditor(this.editorHost, {
      text: model.getValue(EOL_LF),
      mode: this.mode(),
      appearance: mdAppearance(this.host.getAppearance()),
      wordWrap: this.wordWrapEnabled(),
      lineNumbers: this.markdownNumbers(),
      minimap: this.markdownMinimap(),
      bigHeadings: this.bigHeadingsEnabled(),
      richFont: this.richFontInForce(),
      richWidth: NOTE_RICH_WIDTH_PX[this.richWidthInForce()],
      fitNarrow: this.fitNarrowInForce(),
      collapseFrontmatter: this.collapseFrontmatterInForce(),
      // The chevron asks for the wanted value; the tab keeps it as its own choice, the same way as the "Nesta guia" box, and the editor follows from there.
      onToggleFrontmatter: collapsed => this.setCollapseFrontmatterOverride(collapsed),
      // Only typing goes to the model; an external edit came from it.
      onChange: change => { if (change.origin === 'user') this.mirrorToModel(change.changes, change.text); this.outline.textChanged(); this.find.refresh() },
      onSelection: sel => { this.scheduleView(); this.strip.setPosition(sel.line, sel.column, sel.selected); this.cursorLine = sel.line; this.outline.cursorMoved() },
      onScroll: () => { this.scheduleView(); this.scrolled() },
      onFocus: () => this.focusChanged(true),
      onBlur: () => this.focusChanged(false),
      links: noteMdLinks({ path: () => this.path, host: () => this.editorHost, id: () => this.id }),
      codeTokens: (lang, code) => {
        if (!languageIdFor(lang)) return null
        applySchemeTheme(this.host.getScheme())
        return colorizeSpans(code, lang).then(spans => (spans ? lineTokensFromSpans(spans, code) : null))
      },
    })
    // Fenced code is coloured by Monaco's theme, whose token classes are renumbered per theme: a scheme switch applies
    // the new theme and colours the code again.
    this.viewDisposers.push(watchSchemeSwitch(() => {
      applySchemeTheme(this.host.getScheme())
      this.md?.refreshCodeTokens()
    }))
    // Alt+Z flips the word wrap, as the Monaco editor's action does (the markdown editor has no such key of its own).
    this.md.dom.addEventListener('keydown', (ev: KeyboardEvent) => {
      if (ev.altKey && !ev.ctrlKey && !ev.shiftKey && !ev.metaKey && ev.code === 'KeyZ') {
        ev.preventDefault()
        ev.stopPropagation()
        this.host.toggleWordWrap()
      }
    }, true)
    this.watchModel()
    this.applyMode()
  }

  /** Listens to the model this tab shows now (markdown notes: the Monaco editor listens by itself otherwise). */
  private watchModel(): void {
    this.modelSub?.dispose()
    const model = this.model
    this.modelSub = model?.onDidChangeContent(e => {
      if (this.md && !this.mirroring) this.mirrorFromModel(model, e)
      this.contentChanged()
    })
  }

  /** The editor's text is the model's (a change both missed, or a model swapped under it): set it as an external edit. */
  private syncMdFromModel(): void {
    const want = this.model?.getValue(EOL_LF)
    if (this.md && want !== undefined && this.md.getText() !== want) this.md.applyExternal({ fullText: want })
  }

  /** Typing in the markdown editor: the same ranges replaced in the model (in the model's EOL). */
  private mirrorToModel(changes: readonly MdChange[], text: () => string): void {
    const model = this.model
    if (!model) return
    const eol = model.getEOL()
    const toModel = (s: string): string => (eol === '\n' ? s : s.replace(/\n/g, eol))
    const ops = changes.map(c => {
      const start = modelPositionOf(model, c.from)
      const end = c.to === c.from ? start : modelPositionOf(model, c.to)
      return { range: { startLineNumber: start.lineNumber, startColumn: start.column, endLineNumber: end.lineNumber, endColumn: end.column }, text: toModel(c.insert) }
    })
    this.mirroring = true
    try {
      model.applyEdits(ops)
      const want = text()
      if (model.getValue(EOL_LF) !== want) {
        // Never two texts for one file: the editor's, which the person just typed into, wins.
        console.error(`nota ${this.path}: o espelho do editor divergiu do arquivo em memória; texto do editor adotado`)
        model.applyEdits([{ range: model.getFullModelRange(), text: toModel(want) }])
      }
    } finally {
      this.mirroring = false
    }
  }

  /** A change of the model that this tab did not type: the same ranges, as an external edit of its markdown editor. */
  private mirrorFromModel(model: monaco.editor.ITextModel, e: monaco.editor.IModelContentChangedEvent): void {
    const md = this.md
    if (!md || model !== this.model) return
    const extra = model.getEOL().length - 1
    // Only a disk reload flashes its lines (every tab on the file sees it: the edit goes through the shared model).
    const flash = { flash: diskReloading }
    if (!e.isFlush) {
      md.applyExternal(e.changes.map(c => ({
        from: c.rangeOffset - (c.range.startLineNumber - 1) * extra,
        to: c.rangeOffset + c.rangeLength - (c.range.endLineNumber - 1) * extra,
        insert: extra ? c.text.replace(/\r\n?/g, '\n') : c.text,
      })), flash)
    }
    const want = model.getValue(EOL_LF)
    if (md.getText() !== want) {
      if (!e.isFlush) console.error(`nota ${this.path}: o espelho do arquivo em memória divergiu do editor; texto do arquivo adotado`)
      md.applyExternal({ fullText: want }, flash)
    }
  }

  /** The language Monaco gives the file (by its extension), whichever view draws it. */
  languageId(): string { return this.model?.getLanguageId() ?? 'plaintext' }

  // ---------- the language ----------

  /** The language the file's name gives, by Monaco's own detection (a scratch model under another uri with the same name). */
  private detectedLanguage(): string {
    const probe = monaco.editor.createModel('', undefined, monaco.Uri.file(`/__language_probe__/${noteTitle(this.path)}`))
    const id = probe.getLanguageId()
    probe.dispose()
    return id
  }

  /** Puts this tab's own language on the model, when it has one and the model differs. */
  private applyLanguageOverride(): void {
    const model = this.model
    if (!model || !this.langOverride || model.getLanguageId() === this.langOverride) return
    this.changingLanguage = true
    try { monaco.editor.setModelLanguage(model, this.langOverride) } finally { this.changingLanguage = false }
  }

  private watchLanguage(): void {
    this.langSub?.dispose()
    this.langSub = this.model?.onDidChangeLanguage(() => this.languageChangedByAnother())
  }

  /**
   * "Linguagem": this tab's own choice (undefined: back to what the file name says). The model is Monaco's, shared by the tabs
   * of the file, so the language changes for all of them; the other tabs adopt it (`languageChangedByAnother`).
   */
  setLanguage(id: string | undefined): void {
    const model = this.model
    if (!model) return
    this.langOverride = id
    const target = id ?? this.detectedLanguage()
    if (model.getLanguageId() !== target) {
      this.changingLanguage = true
      try { monaco.editor.setModelLanguage(model, target) } finally { this.changingLanguage = false }
    }
    this.followLanguage()
    this.flushView()
  }

  /** Another tab of this file changed the model's language: this tab shows it and keeps it as its own choice. */
  private languageChangedByAnother(): void {
    if (this.changingLanguage || !this.model) return
    const id = this.model.getLanguageId()
    this.langOverride = id === this.detectedLanguage() ? undefined : id
    this.followLanguage()
    this.flushView()
  }

  /** The view and the mode follow the model's language: markdown gets the markdown editor, anything else Monaco (as after a rename). */
  private followLanguage(): void {
    if (!this.model) return
    // A mode the new language does not offer is dropped: the general setting (or the language's first mode) takes over.
    if (this.modeOverride && !this.modes().includes(this.modeOverride)) this.modeOverride = undefined
    this.rebindView(this.editor?.saveViewState())
    this.applyMode()
    this.refreshLineNumbers()
  }

  /** "Nota: escolher linguagem": opens the language box under the strip. */
  openLanguageBox(): void {
    if (!this.model || !this.loaded) return
    const detected = this.detectedLanguage()
    const registered = monaco.languages.getLanguages().map(l => l.id)
    this.outline.closeBox()
    this.prefsBox.hide()
    this.langBox.open({ current: this.languageId(), detected, manual: this.languageId() !== detected, registered })
  }

  /** The modes this file offers (app/shared/notes.ts noteModesFor). */
  modes(): readonly NoteMode[] { return noteModesFor(this.languageId()) }

  /** The mode in force: this tab's own, else the general setting of its engine; one the file does not offer falls back. */
  mode(): NoteMode {
    const modes = this.modes()
    if (this.modeOverride && modes.includes(this.modeOverride)) return this.modeOverride
    const general = this.isMarkdown ? this.host.getMarkdownMode() : this.host.getCodeMode()
    return modes.includes(general) ? general : modes[0]!
  }

  /** "Nota: modo …": this tab's mode, kept in its params. The text is not touched. A file with one mode has nothing to set. */
  setMode(mode: NoteMode): void {
    const modes = this.modes()
    if (modes.length < 2 || !modes.includes(mode)) return
    this.modeOverride = mode
    this.applyMode()
    this.flushView()
  }

  /** "Nota: alternar modo": the next of the modes the file offers. */
  cycleMode(): void { this.setMode(nextNoteMode(this.modes(), this.md?.getMode() ?? this.mode())) }

  /**
   * Puts the mode in force on the view and the strip (after a choice, a setting, or a view that changed engine). In
   * Monaco, "raw" is the same model drawn without colour: the pane's `data-mode` turns every token to the editor's text
   * colour (note.css) and bracket pairs stop being coloured; the model's language, text and undo stay as they are, so
   * another tab on the same file keeps its own mode.
   */
  applyMode(): void {
    const mode = this.mode()
    this.element.dataset.mode = mode
    if (this.md && this.md.getMode() !== mode) this.md.setMode(mode)
    this.md?.setLineNumbers(this.markdownNumbers())
    this.md?.setMinimap(this.markdownMinimap())
    this.editor?.updateOptions({ bracketPairColorization: { enabled: mode !== 'raw' } })
    this.strip.setLanguage(this.languageId())
    this.strip.setModes(this.modes(), mode, this.host.getModeSwitcher())
    this.refreshOutline()
    this.refreshPrefsUi()
  }

  // ---------- find ----------

  /** The markdown editor as something to search; a Monaco tab has none (its own Ctrl+F finds and replaces). */
  private findProvider(): FindProvider | undefined {
    const md = this.md
    if (!md) return undefined
    return {
      search: (query, opts) => md.setSearch(query, opts),
      goto: index => { md.gotoMatch(index) },
      current: () => md.searchState().current,
      count: () => md.searchState().count,
      selection: () => md.selectedText(),
      clear: () => md.clearSearch(),
    }
  }

  /** "Nota: localizar" (`note.find`, Ctrl+F): opens the find bar of a markdown note, or gives its field the keyboard when it is open. */
  openFind(): void {
    if (!this.md || !this.loaded) return
    this.langBox.close()
    this.prefsBox.hide()
    this.find.open()
  }

  /** "Nota: próximo resultado" (`note.find.next`, F3): with the bar open. */
  findNext(): void { if (this.find.isOpen) this.find.next() }

  /** "Nota: resultado anterior" (`note.find.prev`, Shift+F3): with the bar open. */
  findPrev(): void { if (this.find.isOpen) this.find.prev() }

  // ---------- the outline ----------

  /** The outline's shape in force: this tab's own, else the general setting. */
  outlineShape(): NoteOutlineShape { return this.outlineOverride ?? this.host.getOutline() }

  /** The side of the outline's column in force: this tab's own, else the general setting. */
  outlineSide(): NoteOutlineSide { return this.outlineSideOverride ?? this.host.getOutlineSide() }

  /** Puts the outline's form in force (after a setting, an override, the language, the editor or the pane's width changed). */
  refreshOutline(): void {
    this.outline.setForm(noteOutlineForm({ markdown: !!this.md, shape: this.outlineShape(), side: this.outlineSide(), width: this.paneWidth }))
  }

  /** The pane was measured: below the column's minimum width the outline is a box, and back to the column when it widens. */
  paneWidthChanged(width: number): void {
    if (width === this.paneWidth) return
    this.paneWidth = width
    this.find.setWidth(width)
    this.refreshOutline()
  }

  /** "Sumário" (the strip's button, `note.outline`): opens or closes the box, shows or hides the column. */
  toggleOutline(): void {
    if (this.outline.currentForm === 'none') return
    if (this.langBox.isOpen) this.langBox.close()
    this.prefsBox.hide()
    this.outline.toggle()
  }

  /** The outline's pin (`note.outline.dock`): this tab's own shape becomes the other one; the side stays the one in force. */
  toggleOutlineDock(): void {
    if (!this.md) return
    this.setOutlineOverride(this.outlineShape() === 'side' ? 'menu' : 'side')
    this.focus()
  }

  /** This tab's own outline shape (undefined: back to the general setting), kept in its params. */
  setOutlineOverride(shape: NoteOutlineShape | undefined): void {
    this.outlineOverride = shape
    this.refreshOutline()
    this.flushView()
  }

  /** This tab's own side of the outline's column (undefined: back to the general setting), kept in its params. */
  setOutlineSideOverride(side: NoteOutlineSide | undefined): void {
    this.outlineSideOverride = side
    this.refreshOutline()
    this.flushView()
  }

  // ---------- the tab's own preferences ----------

  /** The tab's own values for the preferences (a preference it does not set is absent). */
  prefOverrides(): NotePrefOverrides {
    const own: NotePrefOverrides = {
      wordWrap: this.wordWrapOverride, minimap: this.minimapOverride, lineNumbers: this.lineNumbersOverride,
      outline: this.outlineOverride, outlineSide: this.outlineSideOverride,
      bigHeadings: this.bigHeadingsOverride, richFont: this.richFontOverride, richWidth: this.richWidthOverride, fitNarrow: this.fitNarrowOverride,
      collapseFrontmatter: this.collapseFrontmatterOverride,
    }
    return Object.fromEntries(Object.entries(own).filter(([, v]) => v !== undefined))
  }

  /** The general settings, all of them. */
  generalPrefs(): NotePrefs {
    const h = this.host
    return {
      wordWrap: h.getWordWrap(), minimap: h.getMinimap(), lineNumbers: h.getLineNumbers(), outline: h.getOutline(), outlineSide: h.getOutlineSide(),
      bigHeadings: h.getBigHeadings(), richFont: h.getRichFont(), richWidth: h.getRichWidth(), fitNarrow: h.getFitNarrow(),
      collapseFrontmatter: h.getCollapseFrontmatter(),
    }
  }

  /** The value in force of each preference: the tab's own over the general one. */
  effectivePrefs(): NotePrefs { return effectivePrefs(this.prefOverrides(), this.generalPrefs()) }

  bigHeadingsEnabled(): boolean { return this.bigHeadingsOverride ?? this.host.getBigHeadings() }
  richFontInForce(): NoteRichFont { return this.richFontOverride ?? this.host.getRichFont() }
  richWidthInForce(): NoteRichWidth { return this.richWidthOverride ?? this.host.getRichWidth() }
  fitNarrowInForce(): boolean { return this.fitNarrowOverride ?? this.host.getFitNarrow() }
  collapseFrontmatterInForce(): boolean { return this.collapseFrontmatterOverride ?? this.host.getCollapseFrontmatter() }

  /** Puts the effective look of the markdown modes in the editor (after a general setting or the tab's own value changed); the text, cursor and scroll stay. */
  refreshMarkdownLook(): void {
    const md = this.md
    if (!md) return
    md.setBigHeadings(this.bigHeadingsEnabled())
    md.setRichFont(this.richFontInForce())
    md.setRichWidth(NOTE_RICH_WIDTH_PX[this.richWidthInForce()])
    md.setFitNarrow(this.fitNarrowInForce())
    md.setCollapseFrontmatter(this.collapseFrontmatterInForce())
  }

  /** This tab's own bigger-headings choice (undefined: back to the general setting), kept in its params. */
  setBigHeadingsOverride(value: boolean | undefined): void {
    this.bigHeadingsOverride = value
    this.refreshMarkdownLook()
    this.flushView()
  }

  /** This tab's own font of the rich text (undefined: back to the general setting), kept in its params. */
  setRichFontOverride(value: NoteRichFont | undefined): void {
    this.richFontOverride = value
    this.refreshMarkdownLook()
    this.flushView()
  }

  /** This tab's own width of the rich text (undefined: back to the general setting), kept in its params. */
  setRichWidthOverride(value: NoteRichWidth | undefined): void {
    this.richWidthOverride = value
    this.refreshMarkdownLook()
    this.flushView()
  }

  /** This tab's own choice of fitting the rich text to a narrow tab (undefined: back to the general setting), kept in its params. */
  setFitNarrowOverride(value: boolean | undefined): void {
    this.fitNarrowOverride = value
    this.refreshMarkdownLook()
    this.flushView()
  }

  /** This tab's own choice of collapsing the frontmatter in rich mode (undefined: back to the general setting), kept in its params. */
  setCollapseFrontmatterOverride(value: boolean | undefined): void {
    this.collapseFrontmatterOverride = value
    this.refreshMarkdownLook()
    this.flushView()
  }

  /** "Nota: preferências desta guia" (`note.prefs`): opens the "Nesta guia" box under the strip; with it open, the keys come back to it. */
  openPrefsBox(): void {
    if (!this.model || !this.loaded) return
    if (this.prefsBox.isOpen) { this.prefsBox.focus(); return }
    this.langBox.close()
    this.outline.closeBox()
    this.prefsBox.open()
  }

  /** The strip's preferences button: opens the box, or closes it when it is open. */
  togglePrefsBox(): void {
    if (this.prefsBox.isOpen) this.prefsBox.close()
    else this.openPrefsBox()
  }

  /** "Nota: voltar esta guia ao padrão geral" (`note.prefs.reset`): every preference of this tab follows the general settings again. */
  resetPrefs(): void {
    const own = this.prefOverrides()
    for (const d of NOTE_PREFS) if (own[d.id] !== undefined) this.setPrefOverride(d.id, undefined)
  }

  /** The strip's button and the box follow the tab's values (after an override, a general setting, or the mode changed). */
  refreshPrefsUi(): void {
    this.strip.refreshPrefs(tabDiffers(this.prefOverrides(), this.generalPrefs()))
    this.prefsBox.sync()
  }

  /** The tab's preferences as one state: the "Nesta guia" box and the note menu's "Preferências ›" (with its pins) read it. */
  prefsState(): NotePrefsState {
    return { effective: this.effectivePrefs(), overrides: this.prefOverrides(), general: this.generalPrefs(), file: { markdown: this.isMarkdown, mode: this.mode() } }
  }

  /** The tab's own value of any preference by its id (undefined: back to the general setting). The value is the preference's own type. */
  setPrefOverride<K extends NotePrefId>(id: K, value: NotePrefs[K] | undefined): void {
    switch (id) {
      case 'wordWrap': this.setWordWrapOverride(value as boolean | undefined); break
      case 'minimap': this.setMinimapOverride(value as boolean | undefined); break
      case 'lineNumbers': this.setLineNumbersOverride(value as boolean | undefined); break
      case 'outline': this.setOutlineOverride(value as NoteOutlineShape | undefined); break
      case 'outlineSide': this.setOutlineSideOverride(value as NoteOutlineSide | undefined); break
      case 'bigHeadings': this.setBigHeadingsOverride(value as boolean | undefined); break
      case 'richFont': this.setRichFontOverride(value as NoteRichFont | undefined); break
      case 'richWidth': this.setRichWidthOverride(value as NoteRichWidth | undefined); break
      case 'fitNarrow': this.setFitNarrowOverride(value as boolean | undefined); break
      case 'collapseFrontmatter': this.setCollapseFrontmatterOverride(value as boolean | undefined); break
    }
  }

  /** The outline took the editor to a heading's `line` (near the top, the cursor at its end); 0 the top, -1 the end. */
  private goToLine(line: number): void {
    const md = this.md
    if (!md) return
    if (line === 0) { md.reveal(1, 1); md.scrollToLine(0); return }
    if (line < 0) {
      const text = md.getText()
      let lines = 1
      for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) lines++
      md.reveal(lines, Number.MAX_SAFE_INTEGER)
      return
    }
    md.reveal(line, Number.MAX_SAFE_INTEGER)
    md.scrollToLine(line - 1)
  }

  /** Drops the view (Monaco editor or markdown editor) and what it registered; the model stays. */
  private disposeView(): void {
    for (const d of this.viewDisposers.splice(0)) d.dispose()
    this.modelSub?.dispose()
    this.modelSub = undefined
    // The bar goes first: its marks are the markdown editor's, which is going away (a language that is not markdown).
    this.find.hide()
    this.editor?.dispose()
    this.editor = undefined
    this.md?.dispose()
    this.md = undefined
  }

  /** The saved view still to settle (dropped at the first thing the person does in the editor). */
  private pendingView: NoteView | undefined
  private pendingUntil = 0

  /** The view saved in the params, by the engine that wrote it: the other engine's is ignored (opens at the top). */
  private restoreInitialView(view: NoteView): void {
    if (this.md) {
      if (isMarkdownView(view)) this.md.restoreViewState(view)
      return
    }
    if (!this.editor || isMarkdownView(view)) return
    try {
      this.editor.restoreViewState(view as unknown as ViewState)
      this.pendingView = view
      this.pendingUntil = Date.now() + VIEW_SETTLE_MS
    } catch (err) { console.warn(`nota ${this.id}: estado da visão ignorado`, err) }
  }

  private reapplyPendingView(): void {
    if (!this.pendingView || !this.editor) return
    if (Date.now() > this.pendingUntil) { this.pendingView = undefined; return }
    try { this.editor.restoreViewState(this.pendingView as unknown as ViewState) } catch { this.pendingView = undefined }
  }

  // ---------- the file ----------

  private reading: Promise<void> | undefined

  /** Resolves when the file was read or could not be, or is not there and is waited for (`isReady` says which); then it is tried again. */
  whenRead(): Promise<void> {
    if (!this.loading && !this.loaded) this.reading = this.load()
    return this.reading ?? Promise.resolve()
  }

  private async load(): Promise<void> {
    if (this.loading || this.loaded || this.disposed) return
    this.loading = true
    let path: string
    let r: NoteRead
    let missing: 'removed' | 'waiting' | undefined
    do { // renamed during the read: the old name's answer (missing, by then) says nothing of this file
      this.lookAgain = false
      path = this.path
      r = await this.readFile(path)
      const asked = !r.ok && r.missing && !this.began && this.loadedPanel() === undefined ? this.host.awaits?.(this) : undefined
      missing = asked && await asked
    } while ((path !== this.path || this.lookAgain) && !this.disposed)
    this.loading = false
    if (this.disposed || !this.model) return
    if (this.awaiting) { this.awaiting = false; this.unwatch() }
    if (missing && this.loadedPanel() === undefined) {
      this.awaiting = true
      this.editor?.updateOptions({ readOnly: true })
      if (missing === 'removed') this.showState('trash', 'Esta nota foi removida', 'Você pode começar outra com o mesmo nome.')
      else this.showState('clock', 'Esta nota ainda não chegou da outra máquina', 'Se ela vier de lá, aparece aqui sozinha.')
      this.state.begin.hidden = false
      this.watch()
      if (this.api) focusIfStillActive(this.api, () => this.focus())
      return
    }
    if (!r.ok && !r.missing) {
      // Not an empty note: the text is unknown, so there is nothing to edit nor to write (`loaded` stays false).
      // A markdown note has no editor yet: there is nothing to type into.
      this.editor?.updateOptions({ readOnly: true })
      this.showState('x-circle', 'Não foi possível ler a nota', r.message, true)
      if (this.api) focusIfStillActive(this.api, () => this.focus())
      return
    }
    this.editor?.updateOptions({ readOnly: false })
    this.hideState()
    // Another tab has the file: its text (maybe not written yet) stays, and what the disk holds is judged as any change.
    const shared = this.loadedPanel() !== undefined
    if (!shared) {
      // Missing (created a moment ago and already gone, or opened from a stale layout): an empty note that the first keystroke recreates.
      const text = r.ok ? r.text : ''
      this.file.savedText = text
      this.model.setValue(text)
      this.fromNothing = !r.ok
    }
    this.loaded = true
    if (this.isMarkdown) this.createMd()
    this.strip.setShown(true)
    this.applyMode()
    this.scheduleWordCount()
    this.showNotice()
    if (this.initialView) this.restoreInitialView(this.initialView)
    this.syncDirty()
    this.countMonacoPosition()
    this.watch()
    if (shared) void this.onExternalChange()
    this.host.onSourceChange(this)
    if (this.pendingReveal) { const p = this.pendingReveal; this.pendingReveal = undefined; this.reveal(p) }
    if (this.api) focusIfStillActive(this.api, () => this.focus())
  }

  /** What the host awaits may have changed, or arrived. */
  async awaitedChanged(): Promise<void> {
    if (this.loading) { this.lookAgain = true; return }
    if (this.awaiting) return this.whenRead()
    // Opened before the host knew: still empty and untouched, it becomes one that waits.
    const file = this.file
    const untouched = (): boolean => this.loaded && !this.disposed && this.fromNothing && this.file === file && file.panels.size === 1 && this.text === '' && !this.dirty && !file.saving && !file.conflict
    if (!untouched()) return
    const r = await this.readFile(this.path)
    if (!untouched()) return
    // Its folder may not have been there to be watched when the note was opened.
    if (r.ok) { this.fromNothing = false; this.unwatch(); this.watch(); return this.onExternalChange() }
    if (!r.missing || this.began || !this.host.awaits?.(this)) return
    this.loaded = this.fromNothing = false
    this.unwatch()
    // The markdown editor is built over the text read, where its undo history starts.
    if (this.md) this.disposeView()
    await this.whenRead()
  }

  private pendingReveal: LineColumn | undefined

  /** Puts the cursor at a line (and column), centred, as Quick Open's `file:42:7` asks; waits for the text when it is still loading. */
  reveal(pos: LineColumn): void {
    if (!this.loaded || (!this.editor && !this.md) || !this.model) { this.pendingReveal = pos; return }
    if (this.md) {
      // The markdown editor clamps to its text.
      const column = pos.column ?? 1
      if (pos.endLine !== undefined || pos.endColumn !== undefined) this.md.reveal(pos.line, column, pos.endLine ?? pos.line, pos.endColumn ?? column)
      else this.md.reveal(pos.line, column)
      this.scheduleView()
      return
    }
    if (!this.editor) return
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

  /** The markdown editor's version of `expectedTop`: the source line it was asked to put at the top (it settles over a few frames). */
  private expectedLine: number | undefined

  private scrolled(): void {
    if (this.md) {
      if (this.expectedLine !== undefined && Math.abs(this.md.topLine() - this.expectedLine) <= 0.05) return
      if (performance.now() < this.syncSuppressUntil) return
      this.expectedLine = undefined
      this.host.onScroll(this)
      return
    }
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
    if (this.md) return this.md.topLine()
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
    if (this.md) {
      this.syncSuppressUntil = performance.now() + SYNC_ECHO_MS
      this.expectedLine = line
      this.md.scrollToLine(line)
      return
    }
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
  /** Why the last read or write of the file failed, until one works. */
  get lastError(): string | undefined { return this.file.failed?.message }
  /** The file changed outside while text was pending, and the person has not chosen a version: nothing is written. */
  get conflictOpen(): boolean { return this.file.conflict !== undefined }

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

  /** Says something over the note until told otherwise (undefined: nothing to say). */
  setBand(view: NoteBandView | undefined): void {
    if (view?.key === this.bandKey) return
    this.bandKey = view?.key
    for (const b of this.bandButtons.splice(0)) b.remove()
    if (!view) { this.notices.band.hide(); return }
    const buttons = view.buttons.map(({ label, run }) => {
      const b = document.createElement('button'); b.type = 'button'
      b.textContent = label
      b.addEventListener('click', () => {
        for (const x of buttons) x.disabled = true
        void (async () => run())().catch((err: unknown) => {
          if (this.bandKey === view.key) this.notices.band.show(view.title, `${err instanceof Error ? err.message : String(err)} ${view.text}`)
        }).finally(() => { for (const x of buttons) x.disabled = false })
      })
      return b
    })
    this.bandButtons = buttons
    this.notices.band.acts.append(...buttons)
    this.notices.band.show(view.title, view.text)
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
    if (this.awaiting) return this.awaitedChanged()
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
    } else if (choice === 'both' && disk === conflict.shown && this.host.keepBeside) {
      const text = panel.text
      let kept: { ok: true } | { ok: false; message: string }
      try { kept = await this.host.keepBeside(panel, text) } catch (err) { kept = { ok: false, message: err instanceof Error ? err.message : String(err) } }
      if (file.conflict !== conflict) return
      if (!kept.ok) {
        // Nothing was decided: the text is still only here.
        console.error(`nota ${this.path}: as duas versões não foram guardadas: ${kept.message}`)
        this.setFailure(file, { kind: 'write', message: kept.message })
        this.askLater(file)
        return
      }
      const after = this.loadedPanel(file)
      if (!after) return
      // Typed while it was being kept: that is not in the other file, and is asked about.
      if (after.text !== text) { this.openConflict(file, disk); await after.ask(file); return }
      file.conflict = undefined
      after.replaceText(disk)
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
    if (!this.model) return
    if (this.editor) {
      const view = this.editor.saveViewState()
      this.editor.executeEdits('disk', [{ range: this.model.getFullModelRange(), text }])
      this.editor.pushUndoStop()
      if (view) this.editor.restoreViewState(view)
    } else if (this.md) {
      // Only the lines that changed: every markdown tab on the file gets them as one undoable edit, its cursor mapped through it.
      const model = this.model
      const change = changedLines(model.getValue(), text)
      if (change) {
        const start = model.getPositionAt(change.from)
        const end = model.getPositionAt(change.to)
        diskReloading = true
        try {
          model.applyEdits([{ range: { startLineNumber: start.lineNumber, startColumn: start.column, endLineNumber: end.lineNumber, endColumn: end.column }, text: change.insert }])
        } finally {
          diskReloading = false
        }
      }
    } else return
    this.file.unconfirmed = [] // someone else wrote after us
    this.markSaved(this.file, text)
    this.scheduleView()
  }

  /**
   * Text put in by an agent, as one undoable edit: at the end, or in place of everything. The person's cursor, her scroll and the
   * keyboard stay, and what she typed is part of the text it lands on. Saving it is the caller's (`settle`).
   */
  insertText(text: string, where: 'end' | 'all'): void {
    const model = this.model
    if (!model || !this.loaded || this.disposed) return
    const all = model.getFullModelRange()
    const range = where === 'all' ? all : { ...all, startLineNumber: all.endLineNumber, startColumn: all.endColumn }
    if (!this.editor) { model.applyEdits([{ range, text }]); return } // each markdown tab on the file takes it as an edit of its own history
    const view = this.editor.saveViewState()
    this.editor.pushUndoStop()
    this.editor.executeEdits('agent', [{ range, text }])
    this.editor.pushUndoStop()
    if (view) this.editor.restoreViewState(view)
  }

  /** The note now lives at `path` (renamed or saved as): the watcher, the title and the params follow. */
  setPath(path: string): void {
    if (path === this.path) return
    this.unwatch()
    const from = this.path
    this.path = path
    this.strip.setFile(path)
    this.rebindModel()
    this.applyMode()
    this.api?.setTitle(noteTitle(path))
    if (this.loaded) this.watch()
    else if (this.awaiting) void this.awaitedChanged()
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
    if (!this.model) return
    const uri = monaco.Uri.file(this.path)
    if (this.model.uri.toString() === uri.toString()) return
    const old = this.model
    const text = old.getValue()
    const view = this.editor?.saveViewState()
    const existing = monaco.editor.getModel(uri)
    // Not read yet: there is no text of this note to take along (and none to put over another tab's).
    if (this.loaded && existing && existing.getValue() !== text) existing.setValue(text)
    this.model = existing ?? monaco.editor.createModel(this.loaded ? text : '', undefined, uri)
    // The new name detects the language of a fresh model; a language this tab chose stays.
    this.applyLanguageOverride()
    this.watchLanguage()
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
    this.rebindView(view)
    if (!this.modelInUse(old)) old.dispose()
  }

  /**
   * The view follows the model `rebindModel` just put in place. A new extension may change the language: markdown
   * gets the markdown editor, anything else Monaco (the undo history and the view state stay with the old view).
   */
  private rebindView(view: monaco.editor.ICodeEditorViewState | null | undefined): void {
    const model = this.model
    if (!model) return
    if (this.isMarkdown) {
      if (this.editor) this.disposeView()
      if (this.md) { this.watchModel(); this.syncMdFromModel() }
      else if (this.loaded) this.createMd()
      return
    }
    if (!this.editor) {
      this.disposeView()
      this.createMonaco(model)
      // A failed read, or a file that did not arrive, leaves nothing to edit (see `load`).
      if (!this.loaded && (this.awaiting || !this.state.retry.hidden)) this.editor!.updateOptions({ readOnly: true })
      return
    }
    this.editor.setModel(model)
    if (view) this.editor.restoreViewState(view)
  }

  /** A model stays while a Monaco editor or a tab still shows it (markdown tabs have no Monaco editor). */
  private modelInUse(model: monaco.editor.ITextModel): boolean {
    return monaco.editor.getEditors().some(e => e.getModel() === model) || (noteFiles.get(model)?.panels.size ?? 0) > 0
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
    if (this.md) return this.md.getViewState() as NoteView
    const v = this.editor?.saveViewState()
    return v ? (v as unknown as NoteView) : undefined
  }

  private scheduleView(): void {
    if (this.viewTimer || !this.loaded) return
    this.viewTimer = setTimeout(() => { this.viewTimer = undefined; this.flushView() }, VIEW_THROTTLE_MS)
  }

  private flushView(): void {
    if (this.viewTimer) { clearTimeout(this.viewTimer); this.viewTimer = undefined }
    if (this.loaded && !this.disposed) { this.host.onViewChange(this); this.refreshPrefsUi() }
  }

  // ---------- look ----------

  focus(): void {
    if (!this.state.root.hidden && !this.state.retry.hidden) this.state.retry.focus()
    else if (!this.state.root.hidden && !this.state.begin.hidden) this.state.begin.focus()
    else if (this.md) this.md.focus()
    else this.editor?.focus()
  }

  /** The wordWrap option the editor runs with right now ("on" / "off"). */
  wordWrapOption(): string {
    if (this.md) return this.wordWrapEnabled() ? 'on' : 'off'
    return this.editor ? String(this.editor.getOption(monaco.editor.EditorOption.wordWrap)) : ''
  }

  /** This editor's own minimap choice (undefined: follows the general setting). Persisted in the pane params. */
  minimapOverride: boolean | undefined

  /** Whether the minimap shows: the editor's own choice wins over the general setting. */
  minimapEnabled(): boolean { return this.minimapOverride ?? this.host.getMinimap() }

  /** The markdown editor's minimap: the preference, except in the rich mode, which never has one (it acts in raw and formatted). */
  private markdownMinimap(): boolean { return this.minimapEnabled() && this.mode() !== 'rich' }

  /** What the editor really runs with: the minimap option and the width of the minimap element (0 when hidden, or when the tab is not showing). */
  minimapShown(): { option: boolean; width: number } {
    if (this.md) {
      const el = this.md.dom.querySelector<HTMLElement>('.md-minimap')
      return { option: this.markdownMinimap(), width: el ? el.offsetWidth : 0 }
    }
    if (!this.editor) return { option: false, width: 0 }
    const el = this.element.querySelector<HTMLElement>('.monaco-editor .minimap')
    return { option: !!this.editor?.getOption(monaco.editor.EditorOption.minimap).enabled, width: el ? el.offsetWidth : 0 }
  }

  /** Applies the effective minimap to the editor (after the general setting or the override changed). */
  refreshMinimap(): void {
    this.editor?.updateOptions({ minimap: { enabled: this.minimapEnabled(), renderCharacters: false } })
    this.md?.setMinimap(this.markdownMinimap())
  }

  /** "Minimapa deste editor": flips what the editor shows now as its own choice; undefined resets it to the general setting. */
  setMinimapOverride(value: boolean | undefined): void {
    this.minimapOverride = value
    this.refreshMinimap()
    this.flushView()
  }

  /** This editor's own line-numbers choice (undefined: follows the general setting). Persisted in the pane params. */
  lineNumbersOverride: boolean | undefined

  /** The markdown editor's gutter: the preference, except in the rich mode, which never has line numbers. */
  private markdownNumbers(): boolean { return this.lineNumbersEnabled() && this.mode() !== 'rich' }

  /** Whether the line numbers show: the editor's own choice wins over the general setting. */
  lineNumbersEnabled(): boolean { return this.lineNumbersOverride ?? this.host.getLineNumbers() }

  /** What the editor really runs with: the lineNumbers render type and the width of Monaco's gutter numbers (0 when hidden, or when the tab is not showing). */
  lineNumbersShown(): { option: number; width: number } {
    if (this.md) {
      // Monaco's render types: 1 on, 0 off.
      const gutter = this.md.dom.querySelector<HTMLElement>('.cm-lineNumbers')
      return { option: this.markdownNumbers() ? 1 : 0, width: gutter ? gutter.offsetWidth : 0 }
    }
    const el = this.element.querySelector<HTMLElement>('.monaco-editor .line-numbers')
    return { option: this.editor ? this.editor.getOption(monaco.editor.EditorOption.lineNumbers).renderType : -1, width: el ? el.offsetWidth : 0 }
  }

  /** Applies the effective line numbers to the editor (after the general setting or the override changed). */
  refreshLineNumbers(): void {
    this.editor?.updateOptions({ lineNumbers: this.lineNumbersEnabled() ? 'on' : 'off' })
    this.md?.setLineNumbers(this.markdownNumbers())
  }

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
  refreshWordWrap(): void {
    this.editor?.updateOptions({ wordWrap: this.wordWrapEnabled() ? 'on' : 'off' })
    this.md?.setWordWrap(this.wordWrapEnabled())
  }

  /** "Quebra de linha deste editor": sets the editor's own choice; undefined resets it to the general setting. */
  setWordWrapOverride(value: boolean | undefined): void {
    this.wordWrapOverride = value
    this.refreshWordWrap()
    this.flushView()
  }

  setAppearance(appearance: TerminalAppearance): void {
    const font = terminalFontOptions(appearance)
    this.editor?.updateOptions({ fontFamily: font.fontFamily, fontSize: font.fontSize, fontWeight: String(font.fontWeight), fontLigatures: appearance.ligatures, lineHeight: Math.round(font.fontSize * font.lineHeight) })
    this.md?.setAppearance(mdAppearance(appearance))
  }

  private showState(ic: Parameters<typeof setIcon>[1], title: string, text: string, retry = false): void {
    setIcon(this.state.icon, ic)
    this.state.title.textContent = title
    this.state.text.textContent = text
    this.state.retry.hidden = !retry
    this.state.begin.hidden = true
    this.state.root.hidden = false
    this.strip.setShown(false)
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

  /** The markdown editor's scrolling element (CodeMirror's), for the test hooks. */
  private mdScroller(): HTMLElement | null { return this.md?.dom.querySelector<HTMLElement>('.cm-scroller') ?? null }

  /** Scrolls the editor to `top` pixels (a test's stand-in for the wheel). */
  setScrollTop(top: number): void {
    if (this.editor) this.editor.setScrollTop(top, monaco.editor.ScrollType.Immediate)
    else { const el = this.mdScroller(); if (el) el.scrollTop = top }
  }

  private mdSnapshot(md: MdEditor): NoteSnapshot {
    const text = md.getText()
    const lineStarts = [0]
    for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) lineStarts.push(i + 1)
    const at = (offset: number): { line: number; column: number } => {
      let lo = 0, hi = lineStarts.length - 1
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (lineStarts[mid]! <= offset) lo = mid; else hi = mid - 1 }
      return { line: lo + 1, column: offset - lineStarts[lo]! + 1 }
    }
    const vs = md.getViewState() as { selection?: { ranges?: { anchor: number; head: number }[]; main?: number } }
    const ranges = (vs.selection?.ranges ?? []).map(r => ({ start: at(Math.min(r.anchor, r.head)), end: at(Math.max(r.anchor, r.head)), head: at(r.head) }))
    const main = ranges[vs.selection?.main ?? 0]
    const scroller = this.mdScroller()
    return {
      id: this.id, path: this.path, text: this.text, savedText: this.savedText, dirty: this.dirty,
      cursor: main ? { lineNumber: main.head.line, column: main.head.column } : undefined,
      selections: ranges.map(r => ({ startLineNumber: r.start.line, startColumn: r.start.column, endLineNumber: r.end.line, endColumn: r.end.column })),
      selection: main ? { startLine: main.start.line, startColumn: main.start.column, endLine: main.end.line, endColumn: main.end.column } : undefined,
      scrollTop: scroller?.scrollTop ?? 0,
      topLine: this.topLine(),
      viewport: { width: scroller?.clientWidth ?? 0, height: scroller?.clientHeight ?? 0, scrollHeight: scroller?.scrollHeight ?? 0 },
      focused: this.focused,
      error: this.lastError,
    }
  }

  snapshot(): NoteSnapshot {
    if (this.md) return this.mdSnapshot(this.md)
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
    if (this.countTimer) { clearTimeout(this.countTimer); this.countTimer = undefined }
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
    this.langSub?.dispose()
    this.langSub = undefined
    this.outline.dispose()
    this.langBox.dispose()
    this.prefsBox.dispose()
    this.disposeView()
    this.find.dispose()
    this.strip.dispose()
    // Told after the editor is gone: the host drops the actions it had registered for this note.
    this.focused = false
    this.host.onFocus(this, false)
    this.host.onSourceChange(this)
    // The model is shared by uri: it goes when no editor nor tab shows it any more.
    if (this.model && !this.modelInUse(this.model)) this.model.dispose()
    this.model = undefined
  }
}


export { THEME_NAME }
