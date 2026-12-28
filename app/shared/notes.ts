// The note tab's rules, pure and shared by the renderer (app/renderer/note-panel.ts) and the main process
// (app/main/note-files.ts): how a note pane is identified in the layout, what it keeps in its pane params,
// how its file is named, what `.gitignore` must say, and what an external change of the file means.
//
// A note is a pane like a terminal (same dockview, same layout.json), but it has no slot in tetherd: the pane
// id carries a prefix the layout code recognizes (`isNotePanelId`) so the restore never prunes it as a slot the
// daemon does not know. Its state for the next launch lives in the pane's params (`NoteParams`): the file's
// path and the editor's view state (cursor, selections, scroll, folds). That is the model the layout already has
// for the status bar (`details`): the arrangement file says what each tab shows and how, nothing else does.

import { isAfarFile } from './afar-file.ts'

export const NOTE_COMPONENT = 'note'
export const NOTE_TAB = 'note-tab'
export const NOTE_PANEL_PREFIX = 'note:'
export const NOTE_EXTENSION = '.md'
/** The folder a repository's notes go to, under the pane's opening folder. */
export const NOTES_SUBDIR = '.tether/notes'
/** The line that keeps the folder out of git. */
export const GITIGNORE_LINE = '.tether/'

export function isNotePanelId(id: string): boolean {
  return id.startsWith(NOTE_PANEL_PREFIX)
}

/** A fresh pane id: time-ordered (sortable in the file) plus random tail (two notes in the same millisecond). */
export function newNotePanelId(now: number = Date.now(), random: number = Math.random()): string {
  return `${NOTE_PANEL_PREFIX}${now.toString(36).padStart(9, '0')}-${Math.floor(random * 36 ** 4).toString(36).padStart(4, '0')}`
}

/**
 * The editor's view state as the layout keeps it: opaque JSON that the editor reads back. Monaco's `ICodeEditorViewState`
 * for most files; the markdown editor's own (`{ v: 1, selection, top }`, app/renderer/md-editor) for markdown notes.
 * Each engine ignores the other's (`isMarkdownView`).
 */
export type NoteView = Record<string, unknown>

/** The markdown editor's three modes over the same text. */
export type NoteMode = 'raw' | 'formatted' | 'rich'
export const NOTE_MODES: readonly NoteMode[] = ['raw', 'formatted', 'rich']

export function isNoteMode(value: unknown): value is NoteMode {
  return typeof value === 'string' && (NOTE_MODES as readonly string[]).includes(value)
}

/** The modes of a file that Monaco draws: its text without colour, or coloured by its language. */
export type CodeMode = 'raw' | 'formatted'
export const CODE_MODES: readonly CodeMode[] = ['raw', 'formatted']

export function isCodeMode(value: unknown): value is CodeMode {
  return value === 'raw' || value === 'formatted'
}

/**
 * The modes a file offers, by the language Monaco gives it: markdown has the markdown editor's three; plain text has only
 * its raw text; any other language can be shown with or without its colours.
 */
export function noteModesFor(languageId: string): readonly NoteMode[] {
  if (languageId === 'markdown') return NOTE_MODES
  if (languageId === 'plaintext') return ['raw']
  return CODE_MODES
}

/** The mode after `current` among `modes`, wrapping (the first one when `current` is not among them). */
export function nextNoteMode(modes: readonly NoteMode[], current: NoteMode): NoteMode {
  const at = modes.indexOf(current)
  return modes[(at + 1) % modes.length] ?? current
}

/** Where a note shows its mode switcher (settings.json `extensions.note.modeSwitcher`). */
export type ModeSwitcherPlace = 'top' | 'bottom' | 'hidden'

export function isModeSwitcherPlace(value: unknown): value is ModeSwitcherPlace {
  return value === 'top' || value === 'bottom' || value === 'hidden'
}

/** How a markdown note shows its outline (settings.json `extensions.note.outline`): a box under the strip, or a column beside the text. */
export type NoteOutlineShape = 'menu' | 'side'
/** Which side of the text the outline column goes (settings.json `extensions.note.outlineSide`). */
export type NoteOutlineSide = 'left' | 'right'

export function isNoteOutlineShape(value: unknown): value is NoteOutlineShape {
  return value === 'menu' || value === 'side'
}

export function isNoteOutlineSide(value: unknown): value is NoteOutlineSide {
  return value === 'left' || value === 'right'
}

/**
 * Below this width of the note pane, px, the outline column does not fit beside the text: the outline is always the box.
 * The same rule as the strip's container query that sheds the word count (note.css, `max-width: 560px`).
 */
export const NOTE_OUTLINE_SIDE_MIN_WIDTH = 560

/** What the outline is on screen: none (not a markdown note), the box, or the column on one side. */
export type NoteOutlineForm = 'none' | 'menu' | NoteOutlineSide

/** The outline's form for a note: the tab's own shape and side over the general ones; a narrow pane always gets the box. */
export function noteOutlineForm(input: { markdown: boolean; shape: NoteOutlineShape; side: NoteOutlineSide; width: number | undefined }): NoteOutlineForm {
  if (!input.markdown) return 'none'
  if (input.shape === 'menu' || (input.width !== undefined && input.width < NOTE_OUTLINE_SIDE_MIN_WIDTH)) return 'menu'
  return input.side
}

/** The font of the rich mode's text (settings.json `extensions.note.richFont`): the interface's own, or a serif one. */
export type NoteRichFont = 'ui' | 'serif'
/** How wide the rich mode's text column is (settings.json `extensions.note.richWidth`). */
export type NoteRichWidth = 'narrow' | 'medium' | 'wide' | 'full'

export function isNoteRichFont(value: unknown): value is NoteRichFont {
  return value === 'ui' || value === 'serif'
}

export function isNoteRichWidth(value: unknown): value is NoteRichWidth {
  return value === 'narrow' || value === 'medium' || value === 'wide' || value === 'full'
}

/** The rich column's maximum width, px, for each choice; `null` is the whole width of the pane. `medium` is the width the mode always had. */
export const NOTE_RICH_WIDTH_PX: Readonly<Record<NoteRichWidth, number | null>> = { narrow: 640, medium: 820, wide: 1100, full: null }

/** A heading of a markdown note (1-based line), as the markdown editor finds it. */
export interface NoteSection { level: number; text: string; line: number }

/** The section the cursor is in: the last heading at or above its line (undefined above the first heading). */
export function currentSection(sections: readonly NoteSection[], cursorLine: number): NoteSection | undefined {
  let here: NoteSection | undefined
  for (const s of sections) {
    if (s.line > cursorLine) break
    here = s
  }
  return here
}

/** The sections whose title has `query` (case and accents aside); a blank query keeps them all. */
export function filterSections(sections: readonly NoteSection[], query: string): NoteSection[] {
  const fold = (t: string): string => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  const q = fold(query.trim())
  return q ? sections.filter(s => fold(s.text).includes(q)) : [...sections]
}

/** "1 seção", "12 seções". */
export function sectionsCount(n: number): string {
  return n === 1 ? '1 seção' : `${n} seções`
}

/** The name a person reads for each mode (tooltips and the switcher), and its one-letter form for a narrow pane. */
export const NOTE_MODE_LABELS: Readonly<Record<NoteMode, { name: string; letter: string }>> = {
  raw: { name: 'Cru', letter: 'C' },
  formatted: { name: 'Formatado', letter: 'F' },
  rich: { name: 'Rico', letter: 'R' },
}

/** Monaco's language ids and the name a person reads for each; an id not listed reads as itself, capitalized. */
export const LANGUAGE_NAMES: Readonly<Record<string, string>> = {
  plaintext: 'Texto simples', markdown: 'Markdown', typescript: 'TypeScript', javascript: 'JavaScript', json: 'JSON',
  html: 'HTML', css: 'CSS', scss: 'SCSS', less: 'Less', xml: 'XML', yaml: 'YAML', ini: 'INI', python: 'Python',
  rust: 'Rust', go: 'Go', java: 'Java', kotlin: 'Kotlin', swift: 'Swift', csharp: 'C#', cpp: 'C++', c: 'C', php: 'PHP',
  ruby: 'Ruby', lua: 'Lua', r: 'R', sql: 'SQL', mysql: 'MySQL', pgsql: 'PostgreSQL', shell: 'Shell',
  powershell: 'PowerShell', bat: 'Batch', dockerfile: 'Dockerfile', graphql: 'GraphQL', handlebars: 'Handlebars',
  razor: 'Razor', vb: 'Visual Basic', fsharp: 'F#', dart: 'Dart', scala: 'Scala', perl: 'Perl', clojure: 'Clojure',
  elixir: 'Elixir', julia: 'Julia', hcl: 'HCL', proto: 'Protocol Buffers', sol: 'Solidity', 'objective-c': 'Objective-C',
}

/** The name a person reads for a language id. */
export function languageName(id: string): string {
  return LANGUAGE_NAMES[id] ?? (id ? id.charAt(0).toUpperCase() + id.slice(1) : LANGUAGE_NAMES.plaintext!)
}

/**
 * The languages the language box lists: `registered` (Monaco's ids) without repeats, plain text and markdown on top, the rest
 * by the name a person reads. `query` keeps the ones whose name or id has it (case and accents aside).
 */
export function languageChoices(registered: readonly string[], query = ''): string[] {
  const fold = (t: string): string => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  const top = ['plaintext', 'markdown']
  // `search-result` is the id of Monaco's own search view, not a language of a file.
  const ids = [...new Set([...top, ...registered])].filter(id => id !== 'search-result')
  const rest = ids.filter(id => !top.includes(id)).sort((a, b) => languageName(a).localeCompare(languageName(b), 'pt'))
  const q = fold(query.trim())
  return [...top, ...rest].filter(id => !q || fold(languageName(id)).includes(q) || fold(id).includes(q))
}

/** The view state written by the markdown editor (not Monaco's). */
export function isMarkdownView(view: unknown): boolean {
  return !!view && typeof view === 'object' && (view as { v?: unknown }).v === 1
}

export interface NoteParams {
  note: {
    /** Absolute path of the .md file. */
    path: string
    /** Cursor, selections, scroll and folds, as last persisted. */
    view?: NoteView
    /** The folder the file was opened from (Quick Open's root): the pane's opening folder for the next Quick Open or note. */
    cwd?: string
    /** This editor's own minimap choice; absent means it follows the general setting (`extensions.note.minimap`). */
    minimap?: boolean
    /** This editor's own line-numbers choice; absent means it follows the general setting (`extensions.note.lineNumbers`). */
    lineNumbers?: boolean
    /** This editor's own word-wrap choice; absent means it follows the general setting (`extensions.note.wordWrap`). */
    wordWrap?: boolean
    /**
     * This tab's mode; absent means the general setting (`extensions.note.markdownOpenIn` for markdown,
     * `extensions.note.openIn` for a file Monaco draws). A mode the file does not offer falls back to that setting.
     */
    mode?: NoteMode
    /**
     * This tab's own language (a Monaco language id), chosen by the person over the one the file name gives; absent means the
     * name decides. Not a setting: it has no general value.
     */
    lang?: string
    /** This tab's own outline shape; absent means the general setting (`extensions.note.outline`). */
    outline?: NoteOutlineShape
    /** This tab's own side of the outline column; absent means the general setting (`extensions.note.outlineSide`). */
    outlineSide?: NoteOutlineSide
    /** This tab's own choice of bigger headings in the formatted mode; absent means the general setting (`extensions.note.bigHeadings`). */
    bigHeadings?: boolean
    /** This tab's own font of the rich mode's text; absent means the general setting (`extensions.note.richFont`). */
    richFont?: NoteRichFont
    /** This tab's own width of the rich mode's text; absent means the general setting (`extensions.note.richWidth`). */
    richWidth?: NoteRichWidth
    /** This tab's own choice of fitting the rich text to a narrow tab; absent means the general setting (`extensions.note.fitNarrow`). */
    fitNarrow?: boolean
    /** This tab's own choice of collapsing the frontmatter block in rich mode; absent means the general setting (`extensions.note.collapseFrontmatter`). */
    collapseFrontmatter?: boolean
  }
}

/** The note part of a pane's params, when the pane is a note with a path. */
export function noteParams(params: unknown): NoteParams['note'] | undefined {
  if (!params || typeof params !== 'object') return undefined
  const note = (params as { note?: unknown }).note
  if (!note || typeof note !== 'object' || typeof (note as { path?: unknown }).path !== 'string') return undefined
  const { path, view, cwd, minimap, lineNumbers, wordWrap, mode, lang, outline, outlineSide, bigHeadings, richFont, richWidth, fitNarrow, collapseFrontmatter } = note as { path: string; view?: unknown; cwd?: unknown; minimap?: unknown; lineNumbers?: unknown; wordWrap?: unknown; mode?: unknown; lang?: unknown; outline?: unknown; outlineSide?: unknown; bigHeadings?: unknown; richFont?: unknown; richWidth?: unknown; fitNarrow?: unknown; collapseFrontmatter?: unknown }
  return { path, ...(view && typeof view === 'object' ? { view: view as NoteView } : {}), ...(typeof cwd === 'string' && cwd !== '' ? { cwd } : {}), ...(typeof minimap === 'boolean' ? { minimap } : {}), ...(typeof lineNumbers === 'boolean' ? { lineNumbers } : {}), ...(typeof wordWrap === 'boolean' ? { wordWrap } : {}), ...(isNoteMode(mode) ? { mode } : {}), ...(typeof lang === 'string' && lang !== '' ? { lang } : {}), ...(isNoteOutlineShape(outline) ? { outline } : {}), ...(isNoteOutlineSide(outlineSide) ? { outlineSide } : {}), ...(typeof bigHeadings === 'boolean' ? { bigHeadings } : {}), ...(isNoteRichFont(richFont) ? { richFont } : {}), ...(isNoteRichWidth(richWidth) ? { richWidth } : {}), ...(typeof fitNarrow === 'boolean' ? { fitNarrow } : {}), ...(typeof collapseFrontmatter === 'boolean' ? { collapseFrontmatter } : {}) }
}

/**
 * The params with the note's view replaced (or the path changed); other params are kept, the opening folder too when `note` names none.
 * `minimap`, `lineNumbers`, `wordWrap`, `mode`, `lang`, `outline`, `outlineSide`, `bigHeadings`, `richFont`, `richWidth`, `fitNarrow` and `collapseFrontmatter`: absent keeps the
 * stored choice, `null` clears it (back to the general setting), a value sets it.
 */
export function withNote(params: Record<string, unknown> | undefined, note: Omit<NoteParams['note'], 'minimap' | 'lineNumbers' | 'wordWrap' | 'mode' | 'lang' | 'outline' | 'outlineSide' | 'bigHeadings' | 'richFont' | 'richWidth' | 'fitNarrow' | 'collapseFrontmatter'> & { minimap?: boolean | null; lineNumbers?: boolean | null; wordWrap?: boolean | null; mode?: NoteMode | null; lang?: string | null; outline?: NoteOutlineShape | null; outlineSide?: NoteOutlineSide | null; bigHeadings?: boolean | null; richFont?: NoteRichFont | null; richWidth?: NoteRichWidth | null; fitNarrow?: boolean | null; collapseFrontmatter?: boolean | null }): Record<string, unknown> {
  const current = noteParams(params)
  const cwd = note.cwd ?? current?.cwd
  const minimap = note.minimap === undefined ? current?.minimap : note.minimap ?? undefined
  const lineNumbers = note.lineNumbers === undefined ? current?.lineNumbers : note.lineNumbers ?? undefined
  const wordWrap = note.wordWrap === undefined ? current?.wordWrap : note.wordWrap ?? undefined
  const mode = note.mode === undefined ? current?.mode : note.mode ?? undefined
  const lang = note.lang === undefined ? current?.lang : note.lang ?? undefined
  const outline = note.outline === undefined ? current?.outline : note.outline ?? undefined
  const outlineSide = note.outlineSide === undefined ? current?.outlineSide : note.outlineSide ?? undefined
  const bigHeadings = note.bigHeadings === undefined ? current?.bigHeadings : note.bigHeadings ?? undefined
  const richFont = note.richFont === undefined ? current?.richFont : note.richFont ?? undefined
  const richWidth = note.richWidth === undefined ? current?.richWidth : note.richWidth ?? undefined
  const fitNarrow = note.fitNarrow === undefined ? current?.fitNarrow : note.fitNarrow ?? undefined
  const collapseFrontmatter = note.collapseFrontmatter === undefined ? current?.collapseFrontmatter : note.collapseFrontmatter ?? undefined
  return { ...(params ?? {}), note: { path: note.path, ...(note.view ? { view: note.view } : {}), ...(cwd ? { cwd } : {}), ...(minimap !== undefined ? { minimap } : {}), ...(lineNumbers !== undefined ? { lineNumbers } : {}), ...(wordWrap !== undefined ? { wordWrap } : {}), ...(mode !== undefined ? { mode } : {}), ...(lang ? { lang } : {}), ...(outline !== undefined ? { outline } : {}), ...(outlineSide !== undefined ? { outlineSide } : {}), ...(bigHeadings !== undefined ? { bigHeadings } : {}), ...(richFont !== undefined ? { richFont } : {}), ...(richWidth !== undefined ? { richWidth } : {}), ...(fitNarrow !== undefined ? { fitNarrow } : {}), ...(collapseFrontmatter !== undefined ? { collapseFrontmatter } : {}) } }
}

/** What the tab shows: the file name. */
export function noteTitle(path: string): string {
  const parts = path.replace(/[\\/]+$/, '').split(/[\\/]/)
  return parts[parts.length - 1] || path
}

/** The folder of a path (both separators), '' when there is none (a file shown away from the PC has none here). */
export function noteDirOf(path: string): string {
  if (isAfarFile(path)) return ''
  const i = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'))
  return i < 0 ? '' : path.slice(0, i)
}

/**
 * Where `path` is after `from` was renamed to `to`: `to` itself, the same place under a renamed folder, or undefined when
 * the rename does not touch it. Case-insensitive, like the notes' own path matching (Windows).
 */
export function rebasePath(path: string, from: string, to: string): string | undefined {
  const p = path.toLowerCase(), f = from.replace(/[\\/]+$/, '').toLowerCase()
  if (p === f) return to
  if (p.startsWith(f) && (p[f.length] === '\\' || p[f.length] === '/')) return to.replace(/[\\/]+$/, '') + path.slice(f.length)
  return undefined
}

const two = (n: number): string => String(n).padStart(2, '0')

/** `AAAA-MM-DD-HHmm.md`, local time. */
export function noteFileName(now: Date = new Date()): string {
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${NOTE_EXTENSION}`
}

/** `name.md`, else `name-2.md`, `name-3.md`… the first that `exists` denies. */
export function uniqueFileName(name: string, exists: (candidate: string) => boolean): string {
  if (!exists(name)) return name
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  for (let i = 2; ; i++) {
    const candidate = `${stem}-${i}${ext}`
    if (!exists(candidate)) return candidate
  }
}

/** A name typed in the tab's rename, made a file name: trimmed, path separators and illegal characters out, `.md` appended when missing. */
export function cleanNoteName(typed: string): string | undefined {
  let name = typed.trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').replace(/\s+/g, ' ').replace(/[. ]+$/, '')
  if (!name) return undefined
  if (!/\.[A-Za-z0-9]{1,8}$/.test(name)) name += NOTE_EXTENSION
  return name
}

/** The file name of a note born with a title: as a typed name, and always markdown (a title that ends in `.bat` names no program). */
export function titledNoteName(title: string): string | undefined {
  const name = cleanNoteName(title)
  return name === undefined || name.toLowerCase().endsWith(NOTE_EXTENSION) ? name : `${name}${NOTE_EXTENSION}`
}

/**
 * Whether a `.gitignore` already keeps `.tether/` out: a line of `.tether`, `.tether/`, `/.tether`, `/.tether/`
 * or `**​/.tether/`, with or without surrounding spaces; a negation (`!.tether/`) does not count.
 */
export function gitignoreCovers(text: string): boolean {
  return text.split(/\r?\n/).some(line => /^\s*(\*\*\/|\/)?\.tether\/?\s*$/.test(line))
}

/** The `.gitignore` content with the `.tether/` line added at the end (a newline before it when the file does not end with one). */
export function gitignoreWithTether(text: string): string {
  if (gitignoreCovers(text)) return text
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const body = text === '' || text.endsWith('\n') ? text : text + eol
  return `${body}${GITIGNORE_LINE}${eol}`
}

export type ExternalChange = 'keep' | 'reload' | 'ask'

/**
 * What a change of the file on disk means for the open note:
 *   keep    the disk holds what the editor already has, or a text we wrote ourselves (`savedText`, or one of
 *           `ownTexts`, the recent writes): our own save echoed by the watcher, possibly late, while the person
 *           kept typing; nothing came from outside, so nothing to ask;
 *   reload  the disk differs and the editor has no pending edit: take the disk's text, keeping the cursor;
 *   ask     the disk differs and the editor has edits not yet written: the person decides.
 */
export function externalChangeAction(input: { diskText: string; editorText: string; savedText: string; ownTexts?: readonly string[] }): ExternalChange {
  if (input.diskText === input.editorText) return 'keep'
  if (input.diskText === input.savedText || (input.ownTexts ?? []).includes(input.diskText)) return 'keep'
  if (input.editorText === input.savedText) return 'reload'
  return 'ask'
}
