// The note extension's renderer side (F9 slice 1): the three pane types (note editor, markdown preview, HTML
// preview), their commands, the ways a note is born (new, opened from the disk, a file from Ctrl+P or a terminal link),
// its file operations through the tab, the preview family, and the test hooks. This is the code that lived in
// app/renderer/main.ts; it now reaches the core only through TetherUi (app/renderer/ext-api.ts). The panes'
// implementations stay in app/renderer (note-panel.ts, preview-panel.ts, html-preview-panel.ts, monaco.ts); they get
// their files through the bus `ext:note:*` (extensions/note/ipc.ts) injected in their hosts.
import type { IDockviewPanel } from 'dockview-core'
import type { ContextMenuEntry, FilePane, TetherUi, PaneType } from '../../app/renderer/ext-api.ts'
import { isAfar } from '../../app/renderer/afar.ts'
import type { Target } from '../../app/renderer/create.ts'
import { NotePanel, type NoteHost } from '../../app/renderer/note-panel.ts'
import { noteTab, previewTab } from '../../app/renderer/note-tab.ts'
import { paneCwdOfNote } from '../../app/renderer/note-rules.ts'
import { PreviewPanel, type PreviewHost } from '../../app/renderer/preview-panel.ts'
import { HtmlPreviewPanel, openOutsideLabel, reloadLabel, type HtmlPreviewHost } from '../../app/renderer/html-preview-panel.ts'
import { ImagePreviewPanel, type ImagePreviewHost } from '../../app/renderer/image-preview-panel.ts'
import type { PreviewPane } from '../../app/renderer/preview-pane.ts'
import { defineTheme, mirrorThemeVars, monaco, remeasureEditorFonts } from '../../app/renderer/monaco.ts'
import { editorChordCommand, editorKeybindings, runEditorChord } from '../../app/renderer/monaco-chords.ts'
import type { FixedBinding } from '../../app/renderer/keybindings-rules.ts'
import { fileOpenFailedSituation, type OpenFileOptions } from '../../app/renderer/file-open.ts'
import { isHtmlPath, isImagePath, isPdfPath, isPreviewablePath, isSvgPath, newPreviewPanelId, withPreview } from '../../app/shared/preview.ts'
import { stripTether } from '../../app/shared/tether-folder.ts'
import { cleanNoteName, isCodeMode, isModeSwitcherPlace, isNoteMode, isNoteOutlineShape, isNoteOutlineSide, isNoteRichFont, isNoteRichWidth, languageChoices, newNotePanelId, NOTE_COMPONENT, NOTE_TAB, noteDirOf, noteTitle, rebasePath, withNote, type CodeMode, type ModeSwitcherPlace, type NoteMode, type NoteOutlineShape, type NoteOutlineSide, type NoteRichFont, type NoteRichWidth } from '../../app/shared/notes.ts'
import { NOTE_PREF_DEFAULTS, NOTE_PREFS, type NotePrefId, type NotePrefs } from '../../app/shared/note-prefs.ts'
import { shownFile } from '../../app/shared/afar-file.ts'
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { withInput } from '../command-input.ts'
import { noteActs } from './agent-acts.ts'
import { manifest } from './manifest.ts'
import { noteConflictChoice } from './conflict-choice.ts'
import { afarFiles, keepOnLeaving, pcFiles } from './files.ts'
import { noteConflictSituation, noteGitignoreSituation, noteSaveAsFailedSituation, noteTextLostSituation } from './situations.ts'
import { htmlPreviewLayout, imagePreviewLayout, mdPreviewLayout, noteLayout, previewPaneOptions } from './layouts.ts'
import type { NoteChannels } from './ipc.ts'

export { manifest }

export function activate(ui: TetherUi): IDisposable[] {
  const subs: IDisposable[] = []
  const ipc = ui.ipc<NoteChannels>()
  /** Away from the PC: the files are reached by their panes (files.ts), and what needs a path of the PC is out of the menus and the commands. */
  const afar = isAfar()
  const files = afar ? afarFiles({
    daemon: ui.daemon,
    lost: (address, text, why) => { void ui.dialogs.ask(noteTextLostSituation(shownFile(address), why)).then(a => { if (a.choice === 'copy') return ui.shell.writeClipboard(text) }) },
    onSeen: seen => {
      const heard = (): void => { if (!document.hidden) seen() }
      document.addEventListener('visibilitychange', heard)
      return { dispose: () => document.removeEventListener('visibilitychange', heard) }
    },
  }) : pcFiles(ipc, ui.daemon)
  const io = files.io
  /** Rows of a menu, when they apply: the ones that need a path do not afar. */
  const rowsIf = (on: boolean, rows: ContextMenuEntry[]): ContextMenuEntry[] => (on ? rows : [])

  /** The note panes: no slot behind them, a file each. */
  const notes = new Map<string, NotePanel>()
  /** The previews: a pane tied to a file, markdown drawn by the app or an HTML page in an isolated webview. */
  const previews = new Map<string, PreviewPane>()
  /** Removes the editor actions registered as commands by the last note that got the focus. */
  let editorCommandsOff: IDisposable | undefined
  let editorCommandsOwner: NotePanel | undefined

  const wordWrap = (): boolean => ui.settings.get<boolean>('wordWrap') ?? true
  const minimap = (): boolean => ui.settings.get<boolean>('minimap') ?? true
  const lineNumbers = (): boolean => ui.settings.get<boolean>('lineNumbers') ?? true
  const markdownOpenIn = (): NoteMode => { const v = ui.settings.get<string>('markdownOpenIn'); return isNoteMode(v) ? v : 'rich' }
  const codeOpenIn = (): CodeMode => { const v = ui.settings.get<string>('openIn'); return isCodeMode(v) ? v : 'formatted' }
  const modeSwitcher = (): ModeSwitcherPlace => { const v = ui.settings.get<string>('modeSwitcher'); return isModeSwitcherPlace(v) ? v : 'top' }
  const outlineShape = (): NoteOutlineShape => { const v = ui.settings.get<string>('outline'); return isNoteOutlineShape(v) ? v : 'menu' }
  const outlineSide = (): NoteOutlineSide => { const v = ui.settings.get<string>('outlineSide'); return isNoteOutlineSide(v) ? v : 'left' }
  const bigHeadings = (): boolean => ui.settings.get<boolean>('bigHeadings') ?? NOTE_PREF_DEFAULTS.bigHeadings
  const richFont = (): NoteRichFont => { const v = ui.settings.get<string>('richFont'); return isNoteRichFont(v) ? v : NOTE_PREF_DEFAULTS.richFont }
  const richWidth = (): NoteRichWidth => { const v = ui.settings.get<string>('richWidth'); return isNoteRichWidth(v) ? v : NOTE_PREF_DEFAULTS.richWidth }
  const fitNarrow = (): boolean => ui.settings.get<boolean>('fitNarrow') ?? NOTE_PREF_DEFAULTS.fitNarrow
  const collapseFrontmatter = (): boolean => ui.settings.get<boolean>('collapseFrontmatter') ?? NOTE_PREF_DEFAULTS.collapseFrontmatter
  const activeId = (): string | undefined => ui.panes.activeId()
  const setActive = (id: string): void => ui.panes.find(id)?.api.setActive()
  /** A pane's tab menu: the strips' bars and their "⋮" list its rows after their own (app/renderer/bar-menu-rows.ts). */
  const tabEntries = (id: string) => ui.panes.tabMenuEntries(id)

  // ---------- notes ----------

  const notePanelOptions = (path: string) => ({ id: newNotePanelId(), component: NOTE_COMPONENT, tabComponent: NOTE_TAB, title: noteTitle(path), params: withNote(undefined, { path }) })

  /** The save-as an agent asked, while it runs: why it failed is told to the agent, not to the person. */
  let agentSave: { why?: string } | undefined
  /** One save-as at a time, so a failure is told to whoever asked that one. */
  let lastSaveAs: Promise<unknown> = Promise.resolve()
  function saveInTurn(save: () => Promise<unknown>): Promise<unknown> {
    const mine = lastSaveAs.then(save)
    lastSaveAs = mine.catch(() => undefined)
    return mine
  }

  const noteHost: NoteHost = {
    io,
    getScheme: () => ui.theme.scheme(),
    getAppearance: () => ui.theme.appearance(),
    getWordWrap: wordWrap,
    toggleWordWrap: () => ui.settings.set('wordWrap', !wordWrap()),
    getMinimap: minimap,
    getLineNumbers: lineNumbers,
    onFocus: (panel, focused) => {
      // The actions stay registered while the focus is on a transient surface (the palette lists them); the next
      // focused note replaces them, and a disposed note removes its own.
      if (focused) { editorCommandsOff?.dispose(); editorCommandsOff = ui.commands.register(...panel.commands()); editorCommandsOwner = panel }
      else if (editorCommandsOwner === panel && panel.isDisposed) { editorCommandsOff?.dispose(); editorCommandsOff = undefined; editorCommandsOwner = undefined }
    },
    onViewChange: panel => {
      const p = ui.panes.find(panel.id)
      if (!p) return
      const view = panel.viewState()
      p.api.updateParameters(withNote(p.params, { path: panel.path, ...(view ? { view } : {}), minimap: panel.minimapOverride ?? null, lineNumbers: panel.lineNumbersOverride ?? null, wordWrap: panel.wordWrapOverride ?? null, mode: panel.modeOverride ?? null, lang: panel.langOverride ?? null, outline: panel.outlineOverride ?? null, outlineSide: panel.outlineSideOverride ?? null, bigHeadings: panel.bigHeadingsOverride ?? null, richFont: panel.richFontOverride ?? null, richWidth: panel.richWidthOverride ?? null, fitNarrow: panel.fitNarrowOverride ?? null, collapseFrontmatter: panel.collapseFrontmatterOverride ?? null }))
      ui.layout.scheduleSave()
    },
    onDirtyChange: panel => ui.panes.refreshTab(panel.id),
    askConflict: panel => ui.dialogs.ask(noteConflictSituation(panel.path)).then(a => noteConflictChoice(a.choice)),
    saveAsFailed: async reason => {
      if (agentSave) { agentSave.why = reason; return }
      await ui.dialogs.ask(noteSaveAsFailedSituation(reason))
    },
    onSourceChange: panel => { for (const p of previewsOf(panel.path)) p.sourceChanged() },
    onScroll: panel => { for (const p of previewsOf(panel.path)) p.editorScrolled(panel) },
    onBarMenu: (_id, x, y, opener, all, rows) => ui.menus.context(x, y, rows ?? all, opener, { menu: 'note-strip', label: 'Faixa da nota', strip: false, preset: true }),
    tabEntries,
    onPathChange: (panel, from) => { for (const p of previewsOf(from)) p.setPath(panel.path) },
    getMarkdownMode: markdownOpenIn,
    getCodeMode: codeOpenIn,
    getModeSwitcher: modeSwitcher,
    getOutline: outlineShape,
    getOutlineSide: outlineSide,
    getBigHeadings: bigHeadings,
    getRichFont: richFont,
    getRichWidth: richWidth,
    getFitNarrow: fitNarrow,
    getCollapseFrontmatter: collapseFrontmatter,
  }

  /** Adds the pane of a note (in the reference's group by default, or at `target` relative to it). */
  function addNotePanel(path: string, reference?: string, target?: Target): IDockviewPanel {
    const panel = ui.panes.open(notePanelOptions(path), { ...(target ? { target } : {}), ...(reference ? { reference } : {}) })
    ui.layout.scheduleSave()
    return panel
  }

  /** The folder a new note belongs to: the active pane's opening folder, or none. */
  const paneCwdForNote = (): string | undefined => ui.panes.cwdOf(activeId())

  /**
   * The destination a new note starts on: the habit of the desk (else the overall one), checked by main (an "Outro" folder
   * that is gone falls back to the project's). The old per-extension key is handed to the habits first, once.
   */
  async function destinationFor(deskId?: string): ReturnType<typeof ipc.invoke<'destination'>> {
    await adoptLegacyDestination()
    return await ipc.invoke('destination', await ui.habits.noteDestination(deskId))
  }

  /** A note was written at `destination`: the desk's habit and the overall one remember it (the "Outro" folder is `cwd`). */
  function rememberDestination(destination: 'project' | 'home' | 'other', cwd: string | undefined, deskId?: string): void {
    void ui.habits.rememberNoteDestination(destination === 'other' && cwd ? { id: destination, folder: cwd } : { id: destination }, deskId)
  }

  /** The destination main kept in its own state before the habits existed goes to the overall habit once, then the key is dropped. */
  let legacyDone = false
  async function adoptLegacyDestination(): Promise<void> {
    if (legacyDone || isAfar()) return // the PC's own state, adopted by the PC
    try {
      const legacy = await ipc.invoke('legacyDestination')
      if (!legacy) { legacyDone = true; return }
      if (await ui.habits.adoptNoteDestination(legacy)) { await ipc.invoke('dropLegacyDestination'); legacyDone = true }
    } catch { /* the service is not there yet: the next read tries again */ }
  }
  void adoptLegacyDestination()

  /** Asks once per repository whether `.tether/` goes into its `.gitignore`. */
  async function askGitignore(repoRoot: string): Promise<void> {
    const answer = await ui.dialogs.ask(noteGitignoreSituation(repoRoot))
    await ipc.invoke('gitignore', repoRoot, answer.choice === 'add')
  }

  /**
   * "Nova nota" (menu, palette): at the last destination used — the active pane's project (`.tether/notes/`, the folder
   * cut at `.tether`), "Minhas notas", or the last "Outro" folder — opened beside it; in a git repository, the
   * `.gitignore` question once.
   */
  async function newNote(): Promise<void> {
    const reference = activeId()
    const deskId = reference ? ui.panes.deskOf(reference) : undefined
    const last = await destinationFor(deskId)
    const paneCwd = paneCwdForNote()
    const cwd = last.id === 'other' ? last.folder : paneCwd ? stripTether(paneCwd) : undefined
    const prepared = await ipc.invoke('prepare', cwd, last.id)
    rememberDestination(last.id, cwd, deskId)
    const panel = addNotePanel(prepared.path, reference)
    requestAnimationFrame(() => ui.panes.focus(panel.id))
    if (prepared.askGitignore) {
      await askGitignore(prepared.askGitignore)
      ui.panes.focus(panel.id)
    }
  }

  /** The open note showing `path`, if any (paths compared case-insensitively: Windows). */
  function noteByPath(path: string): NotePanel | undefined {
    const key = path.toLowerCase()
    for (const n of notes.values()) if (n.path.toLowerCase() === key) return n
    return undefined
  }

  /** "Abrir nota…": the OS file dialog; a file already open is focused instead of opened twice. */
  async function openNote(path?: string): Promise<void> {
    const reference = activeId()
    const picked = path ?? await ipc.invoke('pickOpen', paneCwdForNote())
    if (!picked) return
    const existing = noteByPath(picked)
    if (existing) { ui.panes.reveal(existing.id); return }
    const panel = addNotePanel(picked, reference)
    requestAnimationFrame(() => ui.panes.focus(panel.id))
  }

  /**
   * A text file (Ctrl+P, a terminal link, "abrir o arquivo-fonte"): in the focused pane's tab group (or beside it), as a
   * note tab that remembers the root it was opened from; a tab already showing the file is focused.
   */
  function openTextFile(path: string, opts: OpenFileOptions): void {
    const existing = noteByPath(path)
    if (existing && opts.quiet) return
    if (existing) {
      // Wherever the tab is (another desk, a pad, the drawer): its place comes to the front.
      ui.panes.reveal(existing.id)
      if (opts.position) existing.reveal(opts.position)
      return
    }
    const options = { ...notePanelOptions(path), params: withNote(undefined, { path, ...(opts.root ? { cwd: opts.root } : {}) }) }
    // An agent's link for another desk: the tab is born there, behind; the visible desk and the keyboard stay.
    if (opts.deskId) {
      const born = ui.panes.openOnDesk(options, opts.deskId, opts.front ? { front: true } : undefined)
      if (born) ui.layout.scheduleSave()
      if (born && opts.position) notes.get(born.id)?.reveal(opts.position)
      return
    }
    const reference = opts.reference ?? activeId()
    const panel = ui.panes.open(options, { ...(opts.side ? { target: { level: 'pane', placement: 'right' } as Target } : {}), ...(reference ? { reference } : {}) })
    ui.layout.scheduleSave()
    if (opts.position) notes.get(panel.id)?.reveal(opts.position)
    // Seen, not only focused: the tab's board opens if it was collapsed, and its pad or desk comes forward.
    if (!opts.quiet) ui.panes.reveal(panel.id)
  }

  /** "Salvar nota como…": the OS save dialog; the note moves to the chosen file (the old one stays as it was). */
  async function saveNoteAs(id = activeNoteId()): Promise<void> {
    const note = id ? notes.get(id) : undefined
    if (!note) return
    const picked = await ipc.invoke('pickSaveAs', note.path)
    if (!picked || picked === note.path) { note.focus(); return }
    await saveInTurn(() => note.saveAs(picked))
    ui.panes.refreshTab(note.id)
    note.focus()
  }

  /** The active pane when it is a note (the keyboard's last owner when the active pane is not conclusive). */
  function activeNoteId(): string | undefined {
    const active = activeId()
    if (active && notes.has(active)) return active
    if (editorCommandsOwner && notes.has(editorCommandsOwner.id)) return editorCommandsOwner.id
    return undefined
  }

  /** The tab's rename: the file is renamed in its folder (`.md` added when missing); a refusal keeps the old name. */
  async function renameNote(id: string, typed: string): Promise<void> {
    const note = notes.get(id)
    const name = cleanNoteName(typed)
    if (!note || !name || name === noteTitle(note.path)) return
    const dir = noteDirOf(note.path)
    const sep = note.path.includes('\\') ? '\\' : '/'
    const to = dir ? `${dir}${sep}${name}` : name
    const r = await ipc.invoke('rename', note.path, to)
    if (!r.ok) { console.warn(`renomear nota: ${r.message}`); return }
    note.setPath(to)
    ui.panes.refreshTab(id)
  }

  /** Main's watcher saw the file change: the note that shows it decides (reload, keep, or ask). */
  function onNoteChanged(path: string): void {
    const note = noteByPath(path)
    if (note) void note.onExternalChange()
    for (const p of previews.values()) if (p.watches(path)) p.diskChanged()
  }

  // ---------- previews ----------

  const previewHost: PreviewHost = {
    io,
    getScheme: () => ui.theme.scheme(),
    getAppearance: () => ui.theme.appearance(),
    editorFor: path => { const n = noteByPath(path); return n && n.isReady ? n : undefined },
    onParamsChange: panel => {
      const p = ui.panes.find(panel.id)
      if (!p) return
      p.api.updateParameters(withPreview(p.params, { path: panel.path, ...(panel.line !== undefined ? { line: panel.line } : {}) }))
      ui.layout.scheduleSave()
    },
    activate: panel => { const p = ui.panes.find(panel.id); if (p && !p.api.isGroupActive) p.api.setActive() },
    revealSource: (panel, line) => {
      if (afar) return
      const note = noteByPath(panel.path)
      if (note) { ui.panes.reveal(note.id); note.reveal({ line }); return }
      void ui.openers.open(panel.path, { side: false, root: noteDirOf(panel.path), reference: panel.id, position: { line } })
    },
    onTabMenu: (id, x, y) => ui.panes.showTabMenu(id, x, y),
  }

  /** The previews showing `path` as their file (paths compared case-insensitively: Windows): they follow the editor of that file. */
  function previewsOf(path: string): PreviewPane[] {
    const key = path.toLowerCase()
    return [...previews.values()].filter(p => p.path.toLowerCase() === key)
  }

  /**
   * VS Code's "Open Preview" (`side: false`: a tab in the note's group) and "Open Preview to the Side" (`side: true`:
   * a pane to its right, the keyboard staying in the editor). A file that already has a preview gets that one focused.
   */
  function openPreview(opts: { side: boolean; reference?: string }): IDockviewPanel | undefined {
    const reference = opts.reference ?? activeId()
    const path = reference ? notes.get(reference)?.path ?? previews.get(reference)?.path : undefined
    if (!reference || !path) return undefined
    return showPreview(path, { side: opts.side, reference })
  }

  /** The params of a page born on a fragment; undefined leaves the pane's own defaults. */
  const fragmentParams = (path: string, kind: string, fragment: string | undefined): Record<string, unknown> | undefined =>
    fragment && kind === 'html' ? withPreview(undefined, { path, kind, fragment }) : undefined

  const previewKindFor = (path: string): 'html' | 'image' | 'md' => (isHtmlPath(path) || isPdfPath(path) ? 'html' : isImagePath(path) ? 'image' : 'md')

  /** The preview of `path`, in the group of `reference` or beside it; an existing one is brought forward instead. */
  function showPreview(path: string, opts: { side: boolean; reference?: string; deskId?: string; front?: boolean; quiet?: boolean; fragment?: string }): IDockviewPanel | undefined {
    const kind = previewKindFor(path)
    const key = path.toLowerCase()
    const existing = [...previews.values()].find(p => p.kind === kind && p.path.toLowerCase() === key)
    if (existing) {
      const panel = ui.panes.find(existing.id)
      if (opts.quiet) return panel
      if (opts.fragment && existing instanceof HtmlPreviewPanel) existing.showFragment(opts.fragment)
      panel?.api.setActive()
      requestAnimationFrame(() => existing.focus())
      return panel
    }
    const options = previewPaneOptions(newPreviewPanelId(), path, kind, fragmentParams(path, kind, opts.fragment))
    // An agent's link for another desk: born there, behind, with no keyboard taken.
    if (opts.deskId) {
      const born = ui.panes.openOnDesk(options, opts.deskId, opts.front ? { front: true } : undefined)
      if (born) ui.layout.scheduleSave()
      return born
    }
    const panel = ui.panes.open(options, { ...(opts.side ? { target: { level: 'pane', placement: 'right' } as Target } : {}), ...(opts.reference ? { reference: opts.reference } : {}) })
    ui.layout.scheduleSave()
    // In its own group the preview takes the keyboard; beside the editor the person keeps typing; a quiet open takes none.
    if (opts.quiet) return panel
    if (opts.side) { setActive(opts.reference!); requestAnimationFrame(() => ui.panes.focus(opts.reference!)) }
    else requestAnimationFrame(() => ui.panes.focus(panel.id))
    return panel
  }

  /** Ctrl+P / Ctrl+click on an .html, a PDF or an image: its preview or viewer, in the group of the pane that asked (or beside it). */
  function openPreviewFile(path: string, opts: OpenFileOptions): void {
    if (opts.deskId) { showPreview(path, { side: opts.side, deskId: opts.deskId, ...(opts.front ? { front: true } : {}), ...(opts.fragment ? { fragment: opts.fragment } : {}) }); return }
    const reference = opts.reference ?? activeId()
    // No pane at all: nothing to put a tab next to. A PDF is no text for a note: its preview is born alone.
    if (!reference && !isPdfPath(path)) { addNotePanel(path); return }
    showPreview(path, { side: opts.side && !!reference, ...(reference ? { reference } : {}), ...(opts.quiet ? { quiet: true } : {}), ...(opts.fragment ? { fragment: opts.fragment } : {}) })
  }

  /** From a preview back to its file: the open editor is brought forward (at the preview's line), else the file is opened in the preview's group. */
  function openPreviewSource(id: string, path?: string): void {
    const preview = previews.get(id)
    if (!preview || afar) return
    const file = path ?? preview.path
    const note = noteByPath(file)
    if (note) {
      ui.panes.reveal(note.id)
      if (preview.kind === 'md') note.scrollToLine(preview.topLine())
      return
    }
    void ui.openers.open(file, { side: false, root: noteDirOf(file), reference: id, source: true })
  }

  /** "Abrir no navegador": the file with the system's browser (the same refusals as any file opened with the system). */
  function openInBrowser(path: string): void {
    void ipc.invoke('openInBrowser', path).then(r => { if (!r.ok) void ui.dialogs.ask(fileOpenFailedSituation(r.message)) })
  }

  const htmlPreviewHost: HtmlPreviewHost = {
    io,
    openPage: (partition, path, fragment) => ipc.invoke('htmlOpen', partition, path, fragment),
    closePage: partition => ipc.send('htmlClose', partition),
    onParamsChange: panel => {
      const p = ui.panes.find(panel.id)
      if (!p) return
      p.api.updateParameters(withPreview(p.params, { path: panel.path, kind: 'html', scroll: panel.scrollPosition, ...(panel.fragment ? { fragment: panel.fragment } : {}) }))
      ui.layout.scheduleSave()
    },
    viewSource: (panel, path) => openPreviewSource(panel.id, path),
    openInBrowser: path => openInBrowser(path),
    activate: panel => { const p = ui.panes.find(panel.id); if (p && !p.api.isGroupActive) p.api.setActive() },
    onTabMenu: (id, x, y) => ui.panes.showTabMenu(id, x, y),
    onBarMenu: (_id, x, y, opener, all, rows) => ui.menus.context(x, y, rows ?? all, opener, { menu: 'html-preview', label: 'Prévia HTML', strip: false, preset: true }),
    tabEntries,
  }

  const imagePreviewHost: ImagePreviewHost = {
    io,
    readImage: files.readImage,
    onParamsChange: panel => {
      const p = ui.panes.find(panel.id)
      if (!p) return
      p.api.updateParameters(withPreview(p.params, { path: panel.path, kind: 'image' }))
      ui.layout.scheduleSave()
    },
    viewSource: (panel, path) => openPreviewSource(panel.id, path),
    activate: panel => { const p = ui.panes.find(panel.id); if (p && !p.api.isGroupActive) p.api.setActive() },
    onTabMenu: (id, x, y) => ui.panes.showTabMenu(id, x, y),
    onBarMenu: (_id, x, y, opener, all, rows) => ui.menus.context(x, y, rows ?? all, opener, { menu: 'image-preview', label: 'Prévia de imagem', strip: false, preset: true }),
    tabEntries,
  }

  const openFolder = (path: string): void => { void ui.shell.openPath(noteDirOf(path)).then(r => { if (!r.ok) console.warn(`open folder: ${r.message}`) }) }

  /** "Revelar no explorador" (the explorer extension's command) for the menu's own file: a tab's menu may belong to a pane that
   *  is not the active one (a right-click does not activate the tab); absent while that extension is off. */
  const revealEntry = (path: string): ContextMenuEntry[] => ui.commands.ids().includes('explorer.reveal')
    ? [{ id: 'note.reveal', group: 'folder', icon: 'target', label: 'Revelar no explorador', run: () => { void ui.commands.run('explorer.reveal', path) } }]
    : []

  /** The note's tab menu: new things next to it, the file (rename, save as, its folder), where it lives, close. */
  function showNoteMenu(id: string, x: number, y: number): void {
    const note = notes.get(id)
    if (!note) return
    ui.menus.context(x, y, [
      { id: 'note.new-panel', group: 'new', icon: 'plus', label: ui.panes.newPanelLabel, run: () => ui.panes.newPanelDialog(id) },
      ...rowsIf(!afar, [{ id: 'note.new-note', group: 'new', icon: 'note-pencil', label: 'Nova nota', run: () => { void newNote() } }]),
      'sep',
      ...rowsIf(!afar, [{ id: 'note.rename', sameAs: 'pane.rename', icon: 'pencil-simple', label: 'Renomear…', run: () => { void ui.panes.startRename(id) } }]),
      { id: 'note.toggle-minimap', group: 'settings', icon: 'map-trifold', label: 'Minimapa neste editor', checked: note.minimapEnabled(), run: () => note.setMinimapOverride(!note.minimapEnabled()) },
      { id: 'note.toggle-line-numbers', group: 'settings', icon: 'list-numbers', label: 'Números de linha neste editor', checked: note.lineNumbersEnabled(), run: () => note.setLineNumbersOverride(!note.lineNumbersEnabled()) },
      { id: 'note.toggle-word-wrap', group: 'settings', icon: 'arrow-elbow-down-left', label: 'Quebra de linha neste editor', checked: note.wordWrapEnabled(), run: () => note.setWordWrapOverride(!note.wordWrapEnabled()) },
      ...rowsIf(note.lineNumbersOverride !== undefined, [{ id: 'note.reset-line-numbers', group: 'settings', icon: 'arrow-counter-clockwise', label: 'Números de linha: usar o padrão', run: () => note.setLineNumbersOverride(undefined) }]),
      ...rowsIf(note.minimapOverride !== undefined, [{ id: 'note.reset-minimap', group: 'settings', icon: 'arrow-counter-clockwise', label: 'Minimapa: usar o padrão', run: () => note.setMinimapOverride(undefined) }]),
      ...rowsIf(note.wordWrapOverride !== undefined, [{ id: 'note.reset-word-wrap', group: 'settings', icon: 'arrow-counter-clockwise', label: 'Quebra de linha: usar o padrão', run: () => note.setWordWrapOverride(undefined) }]),
      ...rowsIf(!afar, [{ id: 'note.save-as', group: 'folder', icon: 'floppy-disk', label: 'Salvar nota como…', run: () => { void saveNoteAs(id) } }]),
      ...rowsIf(isPreviewablePath(note.path) && !afar, [{ id: 'note.open-preview', group: 'new', icon: 'eye', label: 'Abrir prévia', run: () => { openPreview({ side: false, reference: id }) } }, { id: 'note.open-preview-side', group: 'new', icon: 'square-split-horizontal', label: 'Abrir prévia ao lado', run: () => { openPreview({ side: true, reference: id }) } }]),
      { id: 'note.copy-link', group: 'folder', sameAs: 'pane.copy-link', icon: 'link', label: 'Copiar link do painel', run: () => ui.panes.copyLink(id) },
      ...rowsIf(!afar, [
        { id: 'note.copy-path', group: 'folder', icon: 'copy', label: 'Copiar caminho da nota', run: () => ui.shell.writeClipboard(note.path) },
        { id: 'note.open-folder', group: 'folder', icon: 'folder-open', label: 'Abrir pasta da nota no Explorer', run: () => openFolder(note.path) },
        ...revealEntry(note.path),
      ]),
      'sep',
      { id: 'note.move', sameAs: 'pane.move', icon: 'arrow-square-out', label: 'Mover…', run: () => ui.panes.move(id) },
      'sep',
      { id: 'note.close', sameAs: 'pane.close', icon: 'x', label: 'Fechar nota', run: () => ui.panes.close(id) },
    ])
  }

  /** The preview's tab menu: its source, where it lives, close. */
  function showPreviewMenu(id: string, x: number, y: number): void {
    const preview = previews.get(id)
    if (!preview) return
    ui.menus.context(x, y, [
      ...(afar || (preview.kind === 'image' && !isSvgPath(preview.path)) || (preview instanceof HtmlPreviewPanel && isPdfPath(preview.shownPath)) ? [] : [{ id: preview.kind === 'md' ? 'note.preview-source' : preview.kind === 'html' ? 'note.html-source' : 'note.image-source', icon: preview.kind === 'md' ? 'note-pencil' : 'brackets-curly', label: preview.kind === 'md' ? 'Abrir o arquivo-fonte' : 'Ver código', run: () => openPreviewSource(id) }]),
      ...(preview instanceof ImagePreviewPanel ? [{ id: 'note.image-reload', icon: 'arrow-clockwise', label: 'Recarregar a imagem', run: () => preview.reload() }] : []),
      ...(preview instanceof HtmlPreviewPanel ? [{ id: 'note.html-browser', icon: 'arrow-square-out', label: openOutsideLabel(preview.shownPath), run: () => openInBrowser(preview.shownPath) }, { id: 'note.html-reload', icon: 'arrow-clockwise', label: reloadLabel(preview.shownPath), run: () => preview.reload() }] : []),
      { id: 'note.copy-link', group: 'folder', sameAs: 'pane.copy-link', icon: 'link', label: 'Copiar link do painel', run: () => ui.panes.copyLink(id) },
      ...rowsIf(!afar, [
        { id: 'note.preview-copy-path', group: 'folder', icon: 'copy', label: 'Copiar caminho do arquivo', run: () => ui.shell.writeClipboard(preview.path) },
        { id: 'note.preview-open-folder', group: 'folder', icon: 'folder-open', label: 'Abrir pasta do arquivo no Explorer', run: () => openFolder(preview.path) },
        ...revealEntry(preview.path),
      ]),
      'sep',
      { id: 'note.move', sameAs: 'pane.move', icon: 'arrow-square-out', label: 'Mover…', run: () => ui.panes.move(id) },
      'sep',
      { id: 'note.close-preview', sameAs: 'pane.close', icon: 'x', label: 'Fechar prévia', run: () => ui.panes.close(id) },
    ])
  }

  // ---------- pane types ----------

  /** Keeps `map` in step with a pane's life: set on init (dockview gives the id there), removed on dispose. */
  function tracked<T extends M & { id: string; init(params: never): void; dispose(): void }, M>(pane: T, map: Map<string, M>): T {
    const init = pane.init.bind(pane) as (params: never) => void
    pane.init = ((params: never) => { init(params); map.set(pane.id, pane) }) as T['init']
    const dispose = pane.dispose.bind(pane)
    pane.dispose = () => { const k = pane.id; dispose(); if (map.get(k) === pane) map.delete(k) }
    return pane
  }

  // Afar no pane says a file nor a folder: the core would copy it, open it or link to it.
  const pathOf = (pane: { path: string } | undefined): string | undefined => (afar ? undefined : pane?.path)
  const previewCwd = (id: string): string | undefined => { const p = afar ? undefined : previews.get(id); return p ? noteByPath(p.path)?.cwd ?? paneCwdOfNote(p.path) : undefined }
  const previewFile = (id: string): string | undefined => pathOf(previews.get(id))
  const previewFolder = (id: string): string | undefined => { const p = previewFile(id); return p !== undefined ? noteDirOf(p) : undefined }
  const focusPreview = (id: string): void => previews.get(id)?.focus()

  const closePane = (id: string): void => ui.panes.close(id)

  const htmlType: PaneType = {
    ...htmlPreviewLayout, hasSlot: false, icon: 'eye',
    tab: previewTab('html', closePane),
    // A <webview> reloads when it changes parent: the quick view builds a copy of the preview (same file, its own guest) and
    // leaves the tab's page running as it was (app/renderer/pane-fresh.ts).
    peek: 'fresh',
    create: () => tracked(new HtmlPreviewPanel(htmlPreviewHost), previews),
    // The only type allowed to ignore content that can be lost.
    work: { none: 'accepted exception: what is typed in the previewed page may be lost' },
    has: id => previews.get(id) instanceof HtmlPreviewPanel,
    cwdOf: previewCwd,
    fileOf: previewFile,
    folderOf: previewFolder,
    focus: focusPreview,
    contextFlags: () => ['markdown.preview'],
    tabMenu: showPreviewMenu,
  }
  const imageType: PaneType = {
    ...imagePreviewLayout, hasSlot: false, icon: 'file-image',
    tab: previewTab('image', closePane),
    create: () => tracked(new ImagePreviewPanel(imagePreviewHost), previews),
    work: { none: 'only shows the image file' },
    has: id => previews.get(id) instanceof ImagePreviewPanel,
    cwdOf: previewCwd,
    fileOf: previewFile,
    folderOf: previewFolder,
    focus: focusPreview,
    contextFlags: id => { const p = previews.get(id); return p && !afar && isSvgPath(p.path) ? ['markdown.preview'] : [] },
    tabMenu: showPreviewMenu,
  }
  const mdType: PaneType = {
    ...mdPreviewLayout, hasSlot: false, icon: 'eye',
    create: () => tracked(new PreviewPanel(previewHost), previews),
    work: { none: 'only shows the file; the text belongs to its note' },
    tab: previewTab('md', closePane),
    has: id => { const p = previews.get(id); return !!p && p.kind === 'md' },
    cwdOf: previewCwd,
    fileOf: previewFile,
    folderOf: previewFolder,
    focus: focusPreview,
    contextFlags: () => (afar ? [] : ['markdown.preview']),
    tabMenu: showPreviewMenu,
  }
  const noteTabSpec = noteTab({
    isDirty: id => notes.get(id)?.dirty ?? false,
    nameOf: id => { const n = notes.get(id); return n ? noteTitle(n.path) : undefined },
    rename: (id, name) => { void renameNote(id, name) },
    close: closePane,
  })
  // Renaming a note renames its file: afar the tab has no rename.
  if (afar) delete noteTabSpec.rename
  const noteType: PaneType = {
    ...noteLayout, hasSlot: false, icon: 'note-pencil',
    create: () => tracked(new NotePanel(noteHost), notes),
    work: 'content',
    tab: noteTabSpec,
    has: id => notes.has(id),
    cwdOf: id => { const n = afar ? undefined : notes.get(id); return n ? n.cwd ?? paneCwdOfNote(n.path) : undefined },
    fileOf: id => pathOf(notes.get(id)),
    folderOf: id => { const p = pathOf(notes.get(id)); return p !== undefined ? noteDirOf(p) : undefined },
    focus: id => notes.get(id)?.focus(),
    // The preview family's commands act on a note whose file can be previewed (markdown or HTML).
    // 'note.markdown': the tab is drawn by the markdown editor (its three modes apply); 'note.modes': the file offers more than one mode.
    contextFlags: id => { const n = notes.get(id); return [...(isPreviewablePath(pathOf(n) ?? '') ? ['markdown.note'] : []), ...(n?.isMarkdown ? ['note.markdown'] : []), ...(n && n.modes().length > 1 ? ['note.modes'] : [])] },
    closedEntry: id => {
      const path = pathOf(notes.get(id))
      if (path === undefined) return undefined
      return { key: `note:${path}`, reopen: () => { if (noteByPath(path)) return false; void openNote(path); return true } }
    },
    tabMenu: showNoteMenu,
    // A note's link names its file: it reveals the note, or opens it again after it was closed.
    linkFileOf: id => pathOf(notes.get(id)),
    // The tab strip's "prévia ao lado" button.
    canPreviewSide: id => isPreviewablePath(pathOf(notes.get(id)) ?? ''),
    previewSide: id => { openPreview({ side: true, reference: id }) },
    // A two-key chord whose second key is the editor's (Ctrl+K Ctrl+C…): Monaco runs it (a markdown note has none).
    editorChord: (id, first, second) => { const ed = notes.get(id)?.editor; return !!ed && !!editorChordCommand(ed, first, second) },
    runEditorChord: (id, first, ev) => { const ed = notes.get(id)?.editor; if (ed) runEditorChord(ed, first, ev) },
  }
  subs.push(ui.panes.register(htmlType), ui.panes.register(imageType), ui.panes.register(mdType), ui.panes.register(noteType))
  // A file renamed by another extension (the explorer): the notes showing it, or a file under a renamed folder, follow it.
  subs.push(ui.files.onDidRename(({ from, to }) => {
    for (const n of notes.values()) {
      const next = rebasePath(n.path, from, to)
      if (next !== undefined && next !== n.path) n.setPath(next)
    }
  }))

  // ---------- commands ----------

  /** "X deste editor: ligar/desligar" for an on/off preference: flips what the active note runs with now as its own value. */
  function toggleOwnPref(id: 'wordWrap' | 'bigHeadings' | 'fitNarrow' | 'collapseFrontmatter'): void {
    const n = notes.get(activeNoteId() ?? '')
    n?.setPrefOverride(id, !n.effectivePrefs()[id])
  }

  const acts = noteActs(ui, {
    note: pane => notes.get(pane),
    noteByPath,
    read: path => ipc.invoke('read', path),
    hasDesk: deskId => ui.desks.list().some(d => d.id === deskId),
    create: note => ipc.invoke('create', note),
    openOnDesk: (path, deskId) => {
      const born = ui.panes.openOnDesk(notePanelOptions(path), deskId)
      if (born) ui.layout.scheduleSave()
      return born
    },
    saveAs: async (pane, path) => {
      const asked: { why?: string } = {}
      await saveInTurn(async () => {
        agentSave = asked
        try { await notes.get(pane)?.saveAs(path) } finally { agentSave = undefined }
      })
      return asked.why
    },
    deskOf: pane => ui.panes.deskOf(pane),
    previewFile: pane => previews.get(pane)?.path,
    previewOn: (path, deskId) => previewsOf(path).find(p => p.kind === previewKindFor(path) && ui.panes.deskOf(p.id) === deskId)?.id,
    noteOn: (path, deskId) => [...notes.values()].find(n => n.path.toLowerCase() === path.toLowerCase() && ui.panes.deskOf(n.id) === deskId)?.id,
    openPreview: (path, deskId, reference, side) => {
      const options = previewPaneOptions(newPreviewPanelId(), path, previewKindFor(path), undefined)
      const born = side
        ? ui.panes.openOnDesk({ ...options, position: { referencePanel: reference, direction: 'right' } }, deskId)
        : ui.panes.openOnDesk(options, deskId, { reference })
      if (born) ui.layout.scheduleSave()
      return born
    },
    languages: () => languageChoices(monaco.languages.getLanguages().map(l => l.id)),
  })
  // What starts from a path of the PC: afar the command is there and never available, so its menu rows are grey and the palette does not list it.
  const pcCommand: typeof ui.commands.registerCommand = (id, run) => afar
    ? ui.commands.register({ id, title: manifest.contributes?.commands?.find(c => c.command === id)?.title ?? id, when: () => false, run: () => {} })
    : ui.commands.registerCommand(id, run)
  subs.push(
    pcCommand('note.new', withInput(acts.create, () => newNote())),
    ui.commands.registerCommand('note.write', withInput(acts.write, () => {})),
    ui.commands.registerCommand('note.read', withInput(acts.read, () => {})),
    pcCommand('note.open', withInput(acts.open, () => openNote())),
    pcCommand('markdown.preview', withInput(acts.preview, () => { openPreview({ side: false }) })),
    pcCommand('markdown.preview.side', withInput(acts.previewSide, () => { openPreview({ side: true }) })),
    pcCommand('markdown.source', withInput(acts.source, () => { const a = activeId(); if (a && previews.has(a)) openPreviewSource(a) })),
    ui.commands.registerCommand('note.save', withInput(acts.save, () => { const id = activeNoteId(); return id ? notes.get(id)?.save() : undefined })),
    pcCommand('note.save-as', withInput(acts.saveAs, () => saveNoteAs())),
    ui.commands.registerCommand('note.minimap', () => { const n = notes.get(activeNoteId() ?? ''); n?.setMinimapOverride(!n.minimapEnabled()) }),
    ui.commands.registerCommand('note.line-numbers', () => { const n = notes.get(activeNoteId() ?? ''); n?.setLineNumbersOverride(!n.lineNumbersEnabled()) }),
    ui.commands.registerCommand('note.line-numbers.reset', () => notes.get(activeNoteId() ?? '')?.setLineNumbersOverride(undefined)),
    ui.commands.registerCommand('note.minimap.reset', () => notes.get(activeNoteId() ?? '')?.setMinimapOverride(undefined)),
    ui.commands.registerCommand('note.word-wrap', () => toggleOwnPref('wordWrap')),
    ui.commands.registerCommand('note.word-wrap.reset', () => notes.get(activeNoteId() ?? '')?.setWordWrapOverride(undefined)),
    ui.commands.registerCommand('note.big-headings', () => toggleOwnPref('bigHeadings')),
    ui.commands.registerCommand('note.fit-narrow', () => toggleOwnPref('fitNarrow')),
    ui.commands.registerCommand('note.collapse-frontmatter', () => toggleOwnPref('collapseFrontmatter')),
    ui.commands.registerCommand('note.prefs', withInput(acts.prefs, () => notes.get(activeNoteId() ?? '')?.openPrefsBox())),
    ui.commands.registerCommand('note.prefs.reset', () => notes.get(activeNoteId() ?? '')?.resetPrefs()),
    ui.commands.registerCommand('note.mode.raw', withInput(acts.modeRaw, () => notes.get(activeNoteId() ?? '')?.setMode('raw'))),
    ui.commands.registerCommand('note.mode.formatted', withInput(acts.modeFormatted, () => notes.get(activeNoteId() ?? '')?.setMode('formatted'))),
    ui.commands.registerCommand('note.mode.rich', withInput(acts.modeRich, () => notes.get(activeNoteId() ?? '')?.setMode('rich'))),
    ui.commands.registerCommand('note.language', withInput(acts.language, () => notes.get(activeNoteId() ?? '')?.openLanguageBox())),
    ui.commands.registerCommand('note.outline', () => notes.get(activeNoteId() ?? '')?.toggleOutline()),
    ui.commands.registerCommand('note.outline.dock', () => notes.get(activeNoteId() ?? '')?.toggleOutlineDock()),
    ui.commands.registerCommand('note.find', () => notes.get(activeNoteId() ?? '')?.openFind()),
    ui.commands.registerCommand('note.find.next', () => notes.get(activeNoteId() ?? '')?.findNext()),
    ui.commands.registerCommand('note.find.prev', () => notes.get(activeNoteId() ?? '')?.findPrev()),
    ui.commands.registerCommand('note.mode.cycle', withInput(acts.modeCycle, () => notes.get(activeNoteId() ?? '')?.cycleMode())),
  )

  // ---------- chooser items ----------

  // Afar a note is not born nor picked by a folder: the items do nothing.
  if (afar) subs.push(ui.chooser.resolve('note-new', async () => undefined), ui.chooser.resolve('note-open', async () => undefined))
  else subs.push(
    ui.chooser.resolve('note-new', async (cwd, destination, spec) => {
      const chosen = destination === 'home' || destination === 'other' ? destination : 'project'
      const prepared = await ipc.invoke('prepare', cwd || undefined, chosen)
      rememberDestination(chosen, cwd || undefined, spec?.deskId)
      const repo = prepared.askGitignore
      return { options: notePanelOptions(prepared.path), ...(repo ? { after: () => askGitignore(repo) } : {}) }
    }),
    // Where "Nova nota" writes (Guga, 09/11): the project's notes, "Minhas notas" (the setting), or a folder as chosen.
    ui.chooser.destinations('note-new', {
      options: [
        { id: 'project', label: 'Notas do projeto', title: 'Na pasta do projeto, em .tether\\notes', folder: 'edit', suffix: ['.tether', 'notes'] },
        { id: 'home', label: 'Minhas notas', title: 'Na pasta das suas notas (Configurações)', folder: 'fixed', configureTitle: 'Configurar a pasta das minhas notas' },
        { id: 'other', label: 'Outro', title: 'Exatamente na pasta escolhida', folder: 'edit' },
      ],
      initial: spec => destinationFor(spec?.deskId),
      fixedFolder: () => ipc.invoke('personalFolder'),
      configure: () => ui.configuration.reveal('extensions.note.personalFolder'),
    }),
    ui.chooser.resolve('note-open', async cwd => {
      const picked = await ipc.invoke('pickOpen', cwd || undefined)
      if (!picked) return undefined
      const existing = noteByPath(picked)
      if (existing) { ui.panes.reveal(existing.id); return undefined }
      return { options: notePanelOptions(picked) }
    }),
  )

  // ---------- files from Ctrl+P, terminal links, "abrir keybindings.json" ----------
  // An .html file opens as its running page (not for "ver código", nor at a line), a PDF in the same pane (always: it has no
  // source and no lines), an image in the viewer (an SVG still
  // opens as code for "ver código"); every other text file as a note.

  // `paneFor`: the same pane, for the quick view of a file link (an open one is lent; else the card builds a copy from the spec).
  const previewPaneFor = (path: string, { fragment }: OpenFileOptions): FilePane => {
    const kind = isImagePath(path) ? 'image' : 'html'
    const key = path.toLowerCase()
    const existing = [...previews.values()].find(p => p.kind === kind && p.path.toLowerCase() === key)
    const o = previewPaneOptions(newPreviewPanelId(), path, kind, fragmentParams(path, kind, fragment))
    // A copy is born on the fragment; an open page is taken to it.
    const reveal = existing instanceof HtmlPreviewPanel && fragment ? { reveal: () => existing.showFragment(fragment) } : {}
    return { typeId: kind === 'html' ? htmlType.id : imageType.id, ...(existing ? { existing: existing.id } : {}), id: o.id, title: o.title, params: o.params, ...reveal }
  }
  const notePaneFor = (path: string, opts: OpenFileOptions): FilePane => {
    const existing = noteByPath(path)
    const o = notePanelOptions(path)
    const position = opts.position
    return {
      typeId: noteType.id, ...(existing ? { existing: existing.id } : {}), id: o.id, title: o.title,
      params: withNote(undefined, { path, ...(opts.root ? { cwd: opts.root } : {}) }),
      ...(position ? { reveal: (id: string) => notes.get(id)?.reveal(position) } : {}),
    }
  }
  if (!afar) subs.push(
    ui.openers.register({ id: 'note.image-preview', canOpen: (path, opts) => isImagePath(path) && !opts.source, open: openPreviewFile, paneFor: previewPaneFor }),
    ui.openers.register({ id: 'note.html-preview', canOpen: (path, opts) => isHtmlPath(path) && !opts.source && !opts.position, open: openPreviewFile, paneFor: previewPaneFor }),
    ui.openers.register({ id: 'note.pdf-preview', canOpen: path => isPdfPath(path), open: openPreviewFile, paneFor: previewPaneFor }),
    ui.openers.register({ id: 'note.editor', canOpen: () => true, open: openTextFile, paneFor: notePaneFor }),
  )

  // ---------- the shortcuts screen: Monaco's own keybindings, read once from an editor ----------

  let editorBindingsCache: FixedBinding[] | undefined
  subs.push(ui.keybindings.fixedBindings(() => {
    if (editorBindingsCache) return editorBindingsCache
    let editor = [...notes.values()].find(n => n.editor)?.editor
    let throwaway: ReturnType<typeof monaco.editor.create> | undefined
    if (!editor) {
      const el = document.createElement('div')
      el.style.cssText = 'position:absolute;left:-9999px;width:200px;height:100px'
      document.body.append(el)
      throwaway = monaco.editor.create(el, { value: '', language: 'markdown' })
      editor = throwaway
    }
    try {
      const seen = new Set<string>()
      editorBindingsCache = editorKeybindings(editor).filter(k => !seen.has(`${k.command}|${k.keys}`) && seen.add(`${k.command}|${k.keys}`))
        .map(k => ({ command: k.command, title: k.label, group: 'Editor', keys: null, label: k.keys, where: ['note'], source: 'editor' }))
    } finally {
      if (throwaway) { throwaway.dispose(); throwaway.getDomNode()?.parentElement?.remove() }
    }
    return editorBindingsCache
  }))

  // ---------- theme, terminal font, word wrap ----------

  const restyle = (): void => { for (const p of previews.values()) p.restyle() }
  // One Monaco theme for every editor, rebuilt from the tokens just painted.
  const applyScheme = (): void => { monaco.editor.setTheme(defineTheme(ui.theme.scheme())); mirrorThemeVars(); restyle() }
  subs.push(
    ui.theme.onChange(applyScheme),
    ui.theme.onAppearance(a => { for (const n of notes.values()) n.setAppearance(a); restyle(); remeasureEditorFonts() }),
    ui.settings.onChange('wordWrap', v => { for (const n of notes.values()) n.refreshWordWrap() }),
    ui.settings.onChange('minimap', () => { for (const n of notes.values()) n.refreshMinimap() }),
    ui.settings.onChange('lineNumbers', () => { for (const n of notes.values()) n.refreshLineNumbers() }),
    // The general modes and the switcher's place: every tab follows at once (a tab's own mode stays).
    ui.settings.onChange('markdownOpenIn', () => { for (const n of notes.values()) n.applyMode() }),
    ui.settings.onChange('openIn', () => { for (const n of notes.values()) n.applyMode() }),
    ui.settings.onChange('modeSwitcher', () => { for (const n of notes.values()) n.applyMode() }),
    // The outline's general shape and side: the tabs without their own follow at once.
    ui.settings.onChange('outline', () => { for (const n of notes.values()) n.refreshOutline() }),
    ui.settings.onChange('outlineSide', () => { for (const n of notes.values()) n.refreshOutline() }),
    // The markdown modes' look: the tabs without their own value follow at once, the text and the cursor stay.
    ui.settings.onChange('bigHeadings', () => { for (const n of notes.values()) n.refreshMarkdownLook() }),
    ui.settings.onChange('richFont', () => { for (const n of notes.values()) n.refreshMarkdownLook() }),
    ui.settings.onChange('richWidth', () => { for (const n of notes.values()) n.refreshMarkdownLook() }),
    ui.settings.onChange('fitNarrow', () => { for (const n of notes.values()) n.refreshMarkdownLook() }),
    ui.settings.onChange('collapseFrontmatter', () => { for (const n of notes.values()) n.refreshMarkdownLook() }),
  )
  // Any general preference changed: a tab's preferences button and box follow (whether it still differs from the general value).
  for (const d of NOTE_PREFS) subs.push(ui.settings.onChange(d.id, () => { for (const n of notes.values()) n.refreshPrefsUi() }))
  // Editors can be created (a restored layout) before the web font is in: Monaco then caches the fallback font's
  // character widths and draws the caret off the text. Whenever a face finishes loading, measure again.
  const onFontsLoaded = (): void => remeasureEditorFonts()
  document.fonts.addEventListener('loadingdone', onFontsLoaded)
  // The page goes (window closed, reload): every note's pending text is written.
  const flushAll = (): void => { for (const n of notes.values()) n.flush() }
  if (afar) subs.push(keepOnLeaving({ notes: () => [...notes.values()], page: window, doc: document }))
  else window.addEventListener('beforeunload', flushAll)
  subs.push({ dispose: () => { document.fonts.removeEventListener('loadingdone', onFontsLoaded); window.removeEventListener('beforeunload', flushAll) } })

  // ---------- main's events ----------

  subs.push(
    files.onChanged(onNoteChanged),
    // The isolated page of an HTML preview reports what it loaded, and forwards the chords pressed inside it.
    ipc.on('htmlReport', report => { for (const p of previews.values()) if (p instanceof HtmlPreviewPanel && p.hasPartition(report.partition)) p.onReport(report) }),
    ipc.on('htmlLoaded', loaded => { for (const p of previews.values()) if (p instanceof HtmlPreviewPanel && p.hasPartition(loaded.partition)) p.onLoaded(loaded) }),
    ipc.on('htmlGone', partition => { for (const p of previews.values()) if (p instanceof HtmlPreviewPanel && p.hasPartition(partition)) p.onGone() }),
    ipc.on('htmlKey', key => { for (const p of previews.values()) if (p instanceof HtmlPreviewPanel && p.hasPartition(key.partition)) p.replayKey(key) }),
  )

  // ---------- test hooks (window.__tether.ext.note.*, also flat on window.__tether as before) ----------

  ui.test.expose('wordWrap', () => ({ setting: wordWrap(), editors: [...notes.values()].map(n => n.wordWrapOption()) }))
  ui.test.expose('minimap', () => ({
    setting: minimap(),
    editors: [...notes.values()].map(n => ({ id: n.id, override: n.minimapOverride ?? null, enabled: n.minimapEnabled(), shown: n.minimapShown(), visible: n.element.offsetWidth > 0 })),
  }))
  ui.test.expose('lineNumbers', () => ({
    setting: lineNumbers(),
    editors: [...notes.values()].map(n => ({ id: n.id, override: n.lineNumbersOverride ?? null, enabled: n.lineNumbersEnabled(), shown: n.lineNumbersShown(), visible: n.element.offsetWidth > 0 })),
  }))
  ui.test.expose('scrollNote', (id: string, top: number) => { notes.get(id)?.setScrollTop(top) })
  ui.test.expose('previews', () => [...previews.values()].flatMap(p => (p instanceof PreviewPanel ? [p.snapshot()] : [])))
  ui.test.expose('preview', (id: string) => { const p = previews.get(id); return p instanceof PreviewPanel ? p.snapshot() : undefined })
  ui.test.expose('previewRect', (id: string, selector: string) => { const p = previews.get(id); return p instanceof PreviewPanel ? p.rectOf(selector) : undefined })
  ui.test.expose('openPreview', (side: boolean) => openPreview({ side })?.id)
  ui.test.expose('imagePreviews', () => [...previews.values()].flatMap(p => (p instanceof ImagePreviewPanel ? [p.snapshot()] : [])))
  ui.test.expose('imagePreview', (id: string) => { const p = previews.get(id); return p instanceof ImagePreviewPanel ? p.snapshot() : undefined })
  ui.test.expose('htmlPreviews', () => [...previews.values()].flatMap(p => (p instanceof HtmlPreviewPanel ? [p.snapshot()] : [])))
  ui.test.expose('htmlPreview', (id: string) => { const p = previews.get(id); return p instanceof HtmlPreviewPanel ? p.snapshot() : undefined })
  ui.test.expose('htmlPreviewRect', (id: string) => { const p = previews.get(id); return p instanceof HtmlPreviewPanel ? p.viewRect() : undefined })
  ui.test.expose('htmlPreviewAction', (id: string, action: 'reload' | 'setPath', path?: string) => {
    const p = previews.get(id)
    if (!(p instanceof HtmlPreviewPanel)) return
    if (action === 'reload') p.reload()
    else if (typeof path === 'string') p.setPath(path) // what a rename of the file does
  })
  ui.test.expose('noteStrip', (id: string) => { const n = notes.get(id); return n ? { ...n.strip.snapshot(), mode: n.mode(), languageId: n.languageId() } : undefined })
  ui.test.expose('noteOutline', (id: string) => {
    const n = notes.get(id)
    if (!n) return undefined
    const rect = (el: Element | null): { left: number; width: number } | undefined => { const r = el?.getBoundingClientRect(); return r ? { left: r.left, width: r.width } : undefined }
    return { ...n.outline.snapshot(), shape: n.outlineShape(), side: n.outlineSide(), override: n.outlineOverride ?? null, column: rect(n.outline.docked && n.outline.isShown ? n.outline.root : null), editor: rect(n.element.querySelector('.note-editor')) }
  })
  ui.test.expose('noteSetting', (key: NotePrefId, value: string | boolean) => ui.settings.set(key, value))
  // The markdown editor's look as drawn: its root's classes and custom properties, with the text (it must not change with the look).
  ui.test.expose('noteLook', (id: string) => {
    const n = notes.get(id)
    const root = n?.element.querySelector<HTMLElement>('.md-editor')
    if (!n || !root) return undefined
    return { className: root.className, richFont: root.style.getPropertyValue('--md-rich-font'), richWidth: root.style.getPropertyValue('--md-rich-width'), effective: n.effectivePrefs(), overrides: n.prefOverrides(), text: n.snapshot().text, topLine: n.snapshot().topLine, cursor: n.snapshot().cursor }
  })
  ui.test.expose('noteSetPref', <K extends NotePrefId>(id: string, pref: K, value: NotePrefs[K] | undefined) => { notes.get(id)?.setPrefOverride(pref, value) })
  ui.test.expose('notes', () => [...notes.values()].map(n => n.snapshot()))
  ui.test.expose('note', (id: string) => notes.get(id)?.snapshot())
  ui.test.expose('newNote', newNote)
  ui.test.expose('openNote', (path: string) => openNote(path))
  ui.test.expose('editorCommandIds', () => ui.commands.ids().filter(id => id.startsWith('editor.')))

  subs.push({ dispose: () => editorCommandsOff?.dispose() })
  return subs
}
