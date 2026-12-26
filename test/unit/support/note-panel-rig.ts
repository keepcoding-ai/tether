// The real NotePanel (app/renderer/note-panel.ts) under plain Node, over a disk the test holds. Only what needs a browser
// is replaced: Monaco (text models shared by uri, as Monaco shares them, with its change events, EOL and the language
// taken from the extension; editors that tell their changes), the markdown editor (a stand-in with the same interface:
// typing, external edits, undo), the link menu, the icons and the few DOM calls the panel makes. Timers are the test's:
// `mock.timers` with 'setTimeout' alone.
import { mock } from 'node:test'
import { registerHooks } from 'node:module'
import { findMatches, matchFrom, type MdMatch } from '../../../app/renderer/md-editor/find.ts'

export type Read = { ok: true; text: string; mtimeMs: number } | { ok: false; missing: boolean; message: string }
export type Written = { ok: true; mtimeMs: number } | { ok: false; message: string }
export type Choice = 'keep' | 'reload' | 'both' | undefined

/** What the tests use of a NotePanel (its own types need the DOM and Monaco). */
export interface Note {
  id: string
  path: string
  readonly text: string
  readonly dirty: boolean
  readonly isReady: boolean
  readonly element: FakeElement
  readonly editor: FakeEditor | undefined
  readonly md: FakeMd | undefined
  readonly isMarkdown: boolean
  readonly modeOverride: string | undefined
  readonly langOverride: string | undefined
  setLanguage(id: string | undefined): void
  openLanguageBox(): void
  lineNumbersShown(): { option: number; width: number }
  setLineNumbersOverride(value: boolean | undefined): void
  readonly strip: { snapshot(): StripSnapshot; readonly root: FakeElement; readonly foot: FakeElement }
  readonly outline: { snapshot(): OutlineSnapshot; readonly root: FakeElement }
  readonly find: { snapshot(): FindSnapshot; readonly root: FakeElement; readonly input: FakeElement; readonly isOpen: boolean; setWidth(width: number): void; open(): void; close(): void }
  openFind(): void
  setBand(view: { key: string; title: string; text: string; buttons: { label: string; run(): void | Promise<void> }[] } | undefined): void
  findNext(): void
  findPrev(): void
  readonly outlineOverride: string | undefined
  readonly outlineSideOverride: string | undefined
  readonly bigHeadingsOverride: boolean | undefined
  readonly collapseFrontmatterOverride: boolean | undefined
  readonly richFontOverride: string | undefined
  readonly richWidthOverride: string | undefined
  readonly prefsBox: { snapshot(): PrefsSnapshot; readonly root: FakeElement; readonly isOpen: boolean }
  openPrefsBox(): void
  togglePrefsBox(): void
  resetPrefs(): void
  refreshPrefsUi(): void
  prefOverrides(): Record<string, unknown>
  effectivePrefs(): Record<string, unknown>
  refreshMarkdownLook(): void
  setPrefOverride(id: string, value: unknown): void
  outlineShape(): string
  outlineSide(): string
  refreshOutline(): void
  toggleOutline(): void
  toggleOutlineDock(): void
  setOutlineOverride(shape: string | undefined): void
  setOutlineSideOverride(side: string | undefined): void
  paneWidthChanged(width: number): void
  mode(): string
  modes(): readonly string[]
  languageId(): string
  applyMode(): void
  setMode(mode: string): void
  cycleMode(): void
  viewState(): unknown
  init(params: unknown): void
  save(): Promise<void>
  saveAs(path: string): Promise<boolean>
  settle(): Promise<boolean>
  whenRead(): Promise<void>
  insertText(text: string, where: 'end' | 'all'): void
  readonly conflictOpen: boolean
  readonly lastError: string | undefined
  flush(): void
  focus(): void
  setPath(path: string): void
  onExternalChange(): Promise<void>
  awaitedChanged(): Promise<void>
  snapshot(): { text: string; savedText: string; dirty: boolean; error: string | undefined }
  dispose(): void
}

export interface StripSnapshot { shown: boolean; name: string; folder: string; language: string; modes: string[]; current: string | undefined; switcher: 'top' | 'bottom' | 'none'; counters: string; toc: boolean; tocOn: boolean; prefsDiffer: boolean }
export interface PrefsSnapshot {
  open: boolean
  hint: string
  groups: Array<{ title: string; rows: Array<{ id: string; label: string; kind: string; value: string; differs: boolean; dim: boolean; why: string; options: string[] }> }>
  resetAll: { disabled: boolean }
}
export interface FindSnapshot { open: boolean; query: string; count: string; none: boolean; caseSensitive: boolean; narrow: boolean }
export interface OutlineSnapshot { form: string; open: boolean; count: string; pin: string; sections: Array<{ level: number; text: string; line: number; here: boolean }>; empty: string }

type Listener = () => void
const none = { dispose() {} }

export class FakeElement {
  className = ''
  textContent = ''
  hidden = false
  type = ''
  title = ''
  disabled = false
  /** An input's text, and what a selection of it was asked (`select()`). */
  value = ''
  selected = false
  placeholder = ''
  autocomplete = ''
  spellcheck = true
  parentElement: FakeElement | null = null
  readonly attributes: Record<string, string> = {}
  clientHeight = 100
  readonly dataset: Record<string, string> = {}
  readonly style: Record<string, string> = {}
  readonly children: FakeElement[] = []
  private readonly listeners = new Map<string, Listener[]>()
  readonly tag: string
  focusCount = 0
  constructor(tag: string) { this.tag = tag }
  /** As the DOM: a node appended elsewhere leaves its old parent. */
  append(...nodes: FakeElement[]): void { for (const n of nodes) { n.detach(); n.parentElement = this; this.children.push(n) } }
  insertBefore(node: FakeElement, ref: FakeElement | null): void {
    node.detach()
    node.parentElement = this
    const at = ref ? this.children.indexOf(ref) : -1
    if (at < 0) this.children.push(node)
    else this.children.splice(at, 0, node)
  }
  replaceChildren(...nodes: FakeElement[]): void { for (const c of this.children.splice(0)) c.parentElement = null; this.append(...nodes) }
  private detach(): void {
    const p = this.parentElement
    if (!p) return
    const at = p.children.indexOf(this)
    if (at >= 0) p.children.splice(at, 1)
    this.parentElement = null
  }
  /** The class list, over `className`. */
  readonly classList = {
    contains: (c: string): boolean => this.className.split(' ').includes(c),
    add: (c: string): void => { if (!this.classList.contains(c)) this.className = `${this.className} ${c}`.trim() },
    remove: (c: string): void => { this.className = this.className.split(' ').filter(x => x && x !== c).join(' ') },
    toggle: (c: string, on?: boolean): boolean => { const want = on ?? !this.classList.contains(c); if (want) this.classList.add(c); else this.classList.remove(c); return want },
  }
  setAttribute(name: string, value: string): void { this.attributes[name] = String(value) }
  getAttribute(name: string): string | null { return this.attributes[name] ?? null }
  querySelector(): null { return null }
  addEventListener(type: string, fn: Listener): void { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]) }
  focus(): void { this.focusCount++ }
  select(): void { this.selected = true }
  remove(): void { this.detach() }
  click(): void { this.dispatch('click', {}) }
  /** Calls the listeners of `type` with `ev` (what the panel reads of an event). */
  dispatch(type: string, ev: object): void { for (const fn of this.listeners.get(type) ?? []) (fn as (e: object) => void)(ev) }
  /** Every element under this one (not itself), shown or not. */
  all(): FakeElement[] { return this.children.flatMap(c => [c, ...c.all()]) }
  /** This element and everything under it that shows (nothing under a hidden one). */
  shown(): FakeElement[] { return this.hidden ? [] : [this, ...this.children.flatMap(c => c.shown())] }
}

interface Pos { lineNumber: number; column: number }
interface Range { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number }
interface ContentChange { range: Range; rangeOffset: number; rangeLength: number; text: string }
export interface ContentEvent { changes: ContentChange[]; isFlush: boolean }

/** Monaco's text model as far as the panel uses it: one EOL for the whole text (the first one found), offsets counting it. */
export class FakeModel {
  readonly uri: { toString(): string }
  private value: string
  private eol: string
  readonly listeners = new Set<(e: ContentEvent) => void>()
  /** Every change event, in order. */
  readonly events: ContentEvent[] = []
  constructor(value: string, uri: { toString(): string }) {
    this.uri = uri
    this.eol = '\n'
    if (value) this.eol = (value.match(/\r\n/g) ?? []).length * 2 > (value.match(/\r\n|\r|\n/g) ?? []).length ? '\r\n' : '\n'
    this.value = this.normalize(value)
    models.set(uri.toString(), this)
  }
  private normalize(text: string): string { return text.replace(/\r\n|\r|\n/g, this.eol) }
  getValue(eol?: number): string { return eol === 1 ? this.value.replace(/\r\n/g, '\n') : this.value }
  getEOL(): string { return this.eol }
  /** A language set by `setModelLanguage` (shared by every tab on the model, as Monaco's is). */
  language: string | undefined
  readonly languageListeners = new Set<() => void>()
  onDidChangeLanguage(fn: () => void): { dispose(): void } { this.languageListeners.add(fn); return { dispose: () => { this.languageListeners.delete(fn) } } }
  getLanguageId(): string {
    if (this.language) return this.language
    const ext = /\.([^./\\]+)$/.exec(this.uri.toString())?.[1]?.toLowerCase() ?? ''
    return LANGUAGES[ext] ?? 'plaintext'
  }
  private lines(): string[] { return this.value.split(this.eol) }
  getLineCount(): number { return this.lines().length }
  getLineMaxColumn(n: number): number { return (this.lines()[n - 1]?.length ?? 0) + 1 }
  getPositionAt(offset: number): Pos {
    let rest = Math.max(0, Math.min(offset, this.value.length))
    const lines = this.lines()
    for (let i = 0; i < lines.length; i++) {
      if (rest <= lines[i]!.length) return { lineNumber: i + 1, column: rest + 1 }
      rest -= lines[i]!.length + this.eol.length
      if (rest < 0) return { lineNumber: i + 1, column: lines[i]!.length + 1 }
    }
    return { lineNumber: lines.length, column: lines.at(-1)!.length + 1 }
  }
  getOffsetAt(p: Pos): number {
    const lines = this.lines()
    let off = 0
    for (let i = 0; i < p.lineNumber - 1; i++) off += lines[i]!.length + this.eol.length
    return off + Math.min(p.column - 1, lines[p.lineNumber - 1]?.length ?? 0)
  }
  getFullModelRange(): Range { const n = this.getLineCount(); return { startLineNumber: 1, startColumn: 1, endLineNumber: n, endColumn: this.getLineMaxColumn(n) } }
  private emit(e: ContentEvent): void { this.events.push(e); for (const fn of [...this.listeners]) fn(e) }
  setValue(text: string): void {
    const range = this.getFullModelRange(), length = this.value.length
    // As Monaco: a new text brings its own EOL (CRLF when most breaks are), "\n" for one without breaks.
    const breaks = text.match(/\r\n|\r|\n/g) ?? []
    this.eol = breaks.filter(b => b === '\r\n').length * 2 > breaks.length ? '\r\n' : '\n'
    this.value = this.normalize(text)
    this.emit({ isFlush: true, changes: [{ range, rangeOffset: 0, rangeLength: length, text: this.value }] })
  }
  /** Ranges of the text before the edit; applied from the last to the first, as Monaco does. */
  applyEdits(ops: { range: Range; text: string }[]): void {
    const changes = ops.map(op => {
      const from = this.getOffsetAt({ lineNumber: op.range.startLineNumber, column: op.range.startColumn })
      const to = this.getOffsetAt({ lineNumber: op.range.endLineNumber, column: op.range.endColumn })
      return { range: op.range, rangeOffset: from, rangeLength: to - from, text: this.normalize(op.text) }
    }).sort((a, b) => b.rangeOffset - a.rangeOffset)
    for (const c of changes) this.value = this.value.slice(0, c.rangeOffset) + c.text + this.value.slice(c.rangeOffset + c.rangeLength)
    this.emit({ isFlush: false, changes })
  }
  onDidChangeContent(fn: (e: ContentEvent) => void): { dispose(): void } { this.listeners.add(fn); return { dispose: () => { this.listeners.delete(fn) } } }
  dispose(): void { this.disposed = true; models.delete(this.uri.toString()) }
  disposed = false
}

/** The languages Monaco gives a few extensions (by its registered ones); anything else is plain text. */
const LANGUAGES: Record<string, string> = { md: 'markdown', markdown: 'markdown', ts: 'typescript', js: 'javascript', json: 'json', css: 'css', py: 'python' }

const models = new Map<string, FakeModel>()
const editors = new Set<FakeEditor>()

export class FakeEditor {
  private model: FakeModel
  readonly options: Record<string, unknown>
  private readonly onContent: Listener[] = []
  private readonly changed = (): void => { for (const fn of this.onContent) fn() }
  constructor(options: Record<string, unknown>) {
    this.options = options
    this.model = options.model as FakeModel
    this.model.listeners.add(this.changed)
    editors.add(this)
  }
  /** The person types: nothing happens in a read-only editor, as in Monaco. */
  type(text: string): void { if (this.options.readOnly !== true) this.model.setValue(text) }
  executeEdits(_source: string, edits: { range: Range; text: string }[]): void { this.model.applyEdits(edits) }
  getModel(): FakeModel { return this.model }
  setModel(model: FakeModel): void { this.model.listeners.delete(this.changed); this.model = model; model.listeners.add(this.changed) }
  updateOptions(o: Record<string, unknown>): void { Object.assign(this.options, o) }
  onDidChangeModelContent(fn: Listener): { dispose(): void } { this.onContent.push(fn); return none }
  onDidChangeCursorSelection(): { dispose(): void } { return none }
  onDidScrollChange(): { dispose(): void } { return none }
  onDidChangeHiddenAreas(): { dispose(): void } { return none }
  onDidLayoutChange(): { dispose(): void } { return none }
  onDidFocusEditorWidget(): { dispose(): void } { return none }
  onDidBlurEditorWidget(): { dispose(): void } { return none }
  addAction(): void {}
  pushUndoStop(): void {}
  saveViewState(): object { return {} }
  restoreViewState(): void {}
  getVisibleRanges(): [] { return [] }
  getTopForLineNumber(): number { return 0 }
  getScrollTop(): number { return 0 }
  getPosition(): undefined { return undefined }
  getSelection(): undefined { return undefined }
  getSelections(): [] { return [] }
  getLayoutInfo(): { width: number; height: number } { return { width: 0, height: 0 } }
  getScrollHeight(): number { return 0 }
  focus(): void {}
  dispose(): void { this.model.listeners.delete(this.changed); editors.delete(this) }
}

type MdChange = { from: number; to: number; insert: string }
type MdOptions = { text: string; mode: string; wordWrap: boolean; lineNumbers: boolean; minimap?: boolean; bigHeadings: boolean; richFont: string; richWidth: number | null; fitNarrow: boolean; collapseFrontmatter?: boolean; onToggleFrontmatter?(collapsed: boolean): void; onChange(c: { text(): string; changes: MdChange[]; origin: 'user' | 'external' }): void; onSelection?(sel: { line: number; column: number; selected: number }): void; onFocus?(): void; onBlur?(): void }

/** The smallest replacement from `a` to `b`. */
function diff(a: string, b: string): MdChange | null {
  if (a === b) return null
  const max = Math.min(a.length, b.length)
  let p = 0
  while (p < max && a[p] === b[p]) p++
  let s = 0
  while (s < max - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++
  return { from: p, to: a.length - s, insert: b.slice(p, b.length - s) }
}

/** The markdown editor (app/renderer/md-editor/editor.ts MdEditor) without the DOM: a text, its modes and its undo steps. */
export class FakeMd {
  readonly dom = new FakeElement('div')
  private value: string
  mode: string
  readOnly = false
  wordWrap: boolean
  lineNumbers: boolean
  minimap: boolean
  /** The markdown modes' look as the editor holds it now, and every change asked of it (the first entry is the one it was built with). */
  look: { bigHeadings: boolean; richFont: string; richWidth: number | null; fitNarrow: boolean; collapseFrontmatter: boolean }
  readonly lookCalls: string[] = []
  disposed = false
  /** Texts before each step, for undo (typing and external edits alike, as CodeMirror's history keeps both). */
  private readonly undoStack: string[] = []
  /** Every external edit applied (the mirror from the model). */
  readonly external: (MdChange[] | { fullText: string })[] = []
  /** Whether each of them asked to flash its lines (a disk reload), in step with `external`. */
  readonly flashes: boolean[] = []
  restored: unknown
  /** The selection (offsets), as the markdown editor keeps it; find moves it. */
  sel = { from: 0, to: 0 }
  private found = { query: '', caseSensitive: false, matches: [] as MdMatch[], current: -1 }
  private readonly opts: MdOptions
  constructor(opts: MdOptions) { this.opts = opts; this.value = opts.text.replace(/\r\n?/g, '\n'); this.mode = opts.mode; this.wordWrap = opts.wordWrap; this.lineNumbers = opts.lineNumbers; this.minimap = opts.minimap === true; this.look = { bigHeadings: opts.bigHeadings, richFont: opts.richFont, richWidth: opts.richWidth, fitNarrow: opts.fitNarrow, collapseFrontmatter: opts.collapseFrontmatter === true }; mds.add(this) }
  /** The person types: the whole text becomes `next` (one step), told as the smallest change. */
  type(next: string): void {
    if (this.readOnly) return
    const c = diff(this.value, next)
    if (!c) return
    this.undoStack.push(this.value)
    this.value = next
    this.sel = { from: c.from + c.insert.length, to: c.from + c.insert.length }
    this.searchAgain()
    this.opts.onChange({ text: () => this.value, changes: [c], origin: 'user' })
  }
  /** Ctrl+Z: the last step undone, which is typing as far as the panel knows. */
  undo(): boolean {
    const prev = this.undoStack.pop()
    if (prev === undefined) return false
    const c = diff(this.value, prev)!
    this.value = prev
    this.searchAgain()
    this.opts.onChange({ text: () => this.value, changes: [c], origin: 'user' })
    return true
  }
  get undoDepth(): number { return this.undoStack.length }
  getText(): string { return this.value }
  applyExternal(input: MdChange[] | { fullText: string }, o?: { flash?: boolean }): void {
    this.external.push(input)
    this.flashes.push(o?.flash === true)
    let next: string
    if (Array.isArray(input)) {
      next = this.value
      for (const c of [...input].sort((a, b) => b.from - a.from)) next = next.slice(0, c.from) + c.insert + next.slice(c.to)
    } else next = input.fullText
    if (next === this.value) return
    const changes = Array.isArray(input) ? input : [diff(this.value, next)!]
    this.undoStack.push(this.value)
    this.value = next
    this.searchAgain()
    this.opts.onChange({ text: () => this.value, changes, origin: 'external' })
  }
  setMode(m: string): void { this.mode = m }
  getMode(): string { return this.mode }
  setAppearance(): void {}
  setWordWrap(b: boolean): void { this.wordWrap = b }
  setLineNumbers(b: boolean): void { this.lineNumbers = b }
  setMinimap(b: boolean): void { this.minimap = b }
  setBigHeadings(b: boolean): void { this.look.bigHeadings = b; this.lookCalls.push(`bigHeadings ${b}`) }
  setRichFont(f: string): void { this.look.richFont = f; this.lookCalls.push(`richFont ${f}`) }
  setRichWidth(px: number | null): void { this.look.richWidth = px; this.lookCalls.push(`richWidth ${px}`) }
  setFitNarrow(b: boolean): void { this.look.fitNarrow = b; this.lookCalls.push(`fitNarrow ${b}`) }
  setCollapseFrontmatter(b: boolean): void { this.look.collapseFrontmatter = b; this.lookCalls.push(`collapseFrontmatter ${b}`) }
  /** The chevron of the frontmatter block was clicked (asks for `collapsed`). */
  clickFrontmatterChevron(collapsed: boolean): void { this.opts.onToggleFrontmatter?.(collapsed) }
  setReadOnly(b: boolean): void { this.readOnly = b }
  topLine(): number { return 0 }
  /** Every scroll to a line (0-based) and reveal (1-based line, column) asked of the editor, in order. */
  readonly moves: string[] = []
  scrollToLine(line: number): void { this.moves.push(`top ${line}`) }
  reveal(line: number, column?: number): void { this.moves.push(`reveal ${line}:${column === Number.MAX_SAFE_INTEGER ? 'end' : column}`) }
  getViewState(): unknown { return { v: 1, selection: { ranges: [{ anchor: 0, head: 0 }], main: 0 }, top: 0 } }
  restoreViewState(s: unknown): void { this.restored = s }
  /** ATX headings outside a leading frontmatter and fenced code: the parser's answer for the texts the tests use. */
  headings(): { level: number; text: string; line: number }[] {
    const out: { level: number; text: string; line: number }[] = []
    const lines = this.value.split('\n')
    let fence = false
    let i = 0
    if (lines[0] === '---') { const close = lines.indexOf('---', 1); if (close > 0) i = close + 1 }
    for (; i < lines.length; i++) {
      const t = lines[i]!
      if (/^(```|~~~)/.test(t)) { fence = !fence; continue }
      const m = !fence && /^(#{1,6})[ \t]+(.+?)[ \t]*$/.exec(t)
      if (m) out.push({ level: m[1]!.length, text: m[2]!, line: i + 1 })
    }
    return out
  }
  selectedText(): string { return this.value.slice(this.sel.from, this.sel.to) }
  /** The person selects a stretch of the text. */
  select(from: number, to: number): void { this.sel = { from, to } }
  private searchAgain(): void {
    if (!this.found.query) return
    this.found.matches = findMatches(this.value, this.found.query, this.found.caseSensitive)
    this.found.current = matchFrom(this.found.matches, this.sel.from)
  }
  setSearch(query: string, opts: { caseSensitive: boolean }): number {
    const matches = findMatches(this.value, query, opts.caseSensitive)
    this.found = { query, caseSensitive: opts.caseSensitive, matches, current: matchFrom(matches, this.sel.from) }
    return matches.length
  }
  gotoMatch(index: number): number {
    const n = this.found.matches.length
    if (!n) return -1
    const i = ((Math.floor(index) % n) + n) % n
    const m = this.found.matches[i]!
    this.sel = { from: m.from, to: m.to }
    this.found.current = i
    return i
  }
  searchState(): { count: number; current: number } { return { count: this.found.matches.length, current: this.found.current } }
  clearSearch(): void { this.found = { query: '', caseSensitive: false, matches: [], current: -1 } }
  refreshCodeTokens(): void {}
  /** The cursor moves to a 1-based line (what CodeMirror tells as a selection). */
  moveCursor(line: number): void { this.opts.onSelection?.({ line, column: 1, selected: 0 }) }
  focus(): void {}
  hasFocus(): boolean { return false }
  layout(): void {}
  dispose(): void { this.disposed = true; mds.delete(this) }
}
const mds = new Set<FakeMd>()

const uriOf = (path: string): { toString(): string } => ({ toString: () => `file:///${path.replace(/\\/g, '/')}` })
const monaco = {
  Uri: { file: uriOf },
  languages: { getLanguages: () => ['plaintext', 'markdown', 'typescript', 'javascript', 'json', 'css', 'python'].map(id => ({ id })) },
  KeyMod: { Alt: 0 }, KeyCode: { KeyZ: 0 },
  editor: {
    getModel: (uri: { toString(): string }) => models.get(uri.toString()) ?? null,
    createModel: (text: string, _language: unknown, uri: { toString(): string }) => new FakeModel(text, uri),
    create: (_host: unknown, options: Record<string, unknown>) => new FakeEditor(options),
    getEditors: () => [...editors],
    setModelLanguage: (model: FakeModel, id: string) => { model.language = id; for (const fn of [...model.languageListeners]) fn() },
    CursorChangeReason: { Explicit: 3 },
  },
}

const g = globalThis as unknown as Record<string, unknown>
/** The action bars made and not disposed yet: a pane that goes away leaves none behind. */
const liveBars = new Set<unknown>()
export const liveBarCount = (): number => liveBars.size
/** An action bar of the stand-in: its rows (as the real bar reads them) and how many times it was drawn again. */
export interface RigBar { entries(): unknown[]; readonly refreshes: number; /** The "⋮" pressed (no `rows`) or a pinned group (`rows`). */ openMenu(x: number, y: number, opener: unknown, rows?: unknown[]): void }
/** The bars alive now, oldest first. */
export const liveBarList = (): RigBar[] => [...liveBars] as RigBar[]
g.__noteRig = { monaco, createMarkdownEditor: (_parent: unknown, opts: MdOptions) => new FakeMd(opts), liveBars }
/** The listeners the document holds: a pane that goes away takes its own back. */
const docListeners = new Set<unknown>()
export const documentListenerCount = (): number => docListeners.size
g.document = {
  createElement: (tag: string) => new FakeElement(tag), activeElement: null,
  addEventListener(_type: string, fn: unknown) { docListeners.add(fn) },
  removeEventListener(_type: string, fn: unknown) { docListeners.delete(fn) },
}
g.requestAnimationFrame = (fn: () => void) => { fn(); return 0 }

const source = (code: string): string => `data:text/javascript,${encodeURIComponent(code)}`
const STUBS: Record<string, string> = {
  './monaco.ts': source('export const monaco = globalThis.__noteRig.monaco; export const defineTheme = () => "t"; export const THEME_NAME = "t"; export const languageIdFor = () => undefined; export const colorizeSpans = async () => undefined; export const applySchemeTheme = () => false; export const watchSchemeSwitch = () => ({ dispose() {} })'),
  './monaco-links.ts': source('export const installNoteLinkMenu = () => {}'),
  './action-bar.ts': source('export const createActionBar = o => { const live = globalThis.__noteRig.liveBars; const bar = { element: globalThis.document.createElement("div"), refreshes: 0, entries: () => o.entries(), refresh() { bar.refreshes++; o.entries() }, openMenu: (...a) => o.openMenu(...a), changed() { bar.refresh() }, dispose() { live.delete(bar) } }; live.add(bar); return bar }'),
  './icons.ts': source('export const setIcon = () => {}; export const icon = () => globalThis.document.createElement("svg")'),
  './md-editor/editor.ts': source('export const createMarkdownEditor = (...a) => globalThis.__noteRig.createMarkdownEditor(...a)'),
}
registerHooks({
  resolve: (specifier, context, next) => {
    const parent = context.parentURL ?? ''
    const stub = /\/app\/renderer\/note-(panel|strip|outline|find|prefs-box)\.ts$/.test(parent) ? STUBS[specifier] : undefined
    return stub ? { url: stub, shortCircuit: true } : next(specifier, context)
  },
})
// Not a literal: the panel's types need the DOM, which the root typecheck does not have.
const { NotePanel } = await import(new URL('../../../app/renderer/note-panel.ts', import.meta.url).href) as { NotePanel: new (host: unknown) => Note }

/** Lets every promise already on its way finish (no timer runs). */
export async function drain(): Promise<void> { for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve)) }

/** Runs the timers due within `ms` and what they start. */
export async function pass(ms: number): Promise<void> { mock.timers.tick(ms); await drain() }

/** A promise the test ends by hand. */
export function gate<T = void>(): { promise: Promise<T>; open(value: T): void; fail(err: Error): void } {
  let open!: (value: T) => void
  let fail!: (err: Error) => void
  const promise = new Promise<T>((resolve, reject) => { open = resolve; fail = reject })
  return { promise, open, fail }
}

export const FAILED_READ: Read = { ok: false, missing: false, message: 'EACCES: sem permissão' }

let seq = 0

/** One disk, its notes and the questions they ask. */
export class Rig {
  readonly disk = new Map<string, string>()
  /** Every write asked of main, in order (`flush` ones too): what could destroy a file. */
  readonly writes: { path: string; text: string; flush: boolean }[] = []
  readonly questions: { open(choice: Choice): void; fail(err: Error): void }[] = []
  /** The reasons of a failed "Salvar nota como…" shown to the person. */
  readonly saveAsFailures: string[] = []
  readonly watched: string[] = []
  reads = 0
  /** Replaces the next reads / writes while set. */
  onRead: ((path: string) => Read | Promise<Read>) | undefined
  onWrite: ((path: string, text: string) => Written | Promise<Written>) | undefined
  /** Replaces the question while set. */
  onAsk: (() => Promise<Choice>) | undefined
  private readonly open = new Set<Note>()
  /** Every view change told to the host: the panel's view state and its own mode, as the pane params get them. */
  readonly views: { view: unknown; mode: string | undefined; lang: string | undefined; outline: string | undefined; outlineSide: string | undefined; prefs: Record<string, unknown> }[] = []
  /** The markdown mode of the general setting. */
  markdownMode = 'rich'
  /** The mode of the general setting for a file Monaco draws (`extensions.note.openIn`). */
  codeMode = 'formatted'
  /** Where the mode switcher goes (`extensions.note.modeSwitcher`). */
  modeSwitcher = 'top'
  /** The outline's general shape and side (`extensions.note.outline`, `extensions.note.outlineSide`). */
  outlineShape = 'menu'
  outlineSide = 'left'
  /** The markdown modes' general look (`extensions.note.bigHeadings`, `richFont`, `richWidth`). */
  bigHeadings = true
  richFont = 'ui'
  richWidth = 'medium'
  fitNarrow = true
  collapseFrontmatter = true
  /** How many times the word wrap was flipped (Alt+Z, the command). */
  wrapToggles = 0
  /** A path of this rig's own (Monaco's models are global). */
  readonly path = `C:\\notes\\${++seq}\\a.md`

  readDisk(path: string): Read {
    const text = this.disk.get(path)
    return text === undefined ? { ok: false, missing: true, message: 'ENOENT' } : { ok: true, text, mtimeMs: 0 }
  }

  /** The rows of the note's tab menu, as main gives them to the extension (`ui.panes.tabMenuEntries`). */
  tabRows: unknown[] = []
  /** Every "⋮" of the strip's bar: the rows the menu got. */
  readonly barMenus: { all: unknown[]; rows: unknown[] | undefined }[] = []

  readonly host = {
    tabEntries: (): unknown[] => this.tabRows,
    onBarMenu: (_id: string, _x: number, _y: number, _opener: unknown, all: unknown[], rows?: unknown[]): void => { this.barMenus.push({ all, rows }) },
    io: {
      read: async (path: string): Promise<Read> => { this.reads++; return this.onRead ? await this.onRead(path) : this.readDisk(path) },
      write: async (path: string, text: string): Promise<Written> => {
        this.writes.push({ path, text, flush: false })
        const r: Written = this.onWrite ? await this.onWrite(path, text) : { ok: true, mtimeMs: 0 }
        if (r.ok) this.disk.set(path, text)
        return r
      },
      flush: (path: string, text: string): void => { this.writes.push({ path, text, flush: true }); this.disk.set(path, text) },
      watch: (path: string): void => { this.watched.push(path) },
      unwatch: (): void => {},
    },
    getScheme: () => 'dark', getAppearance: () => ({ ligatures: false, fontFamily: 'x', fontSize: 12, lineHeight: 1.2, fontWeight: 400 }),
    getWordWrap: () => true, toggleWordWrap: (): void => { this.wrapToggles++ }, getMinimap: () => false, getLineNumbers: () => true,
    saveAsFailed: async (message: string): Promise<void> => { this.saveAsFailures.push(message) },
    onFocus() {}, onDirtyChange() {}, onSourceChange() {}, onScroll() {}, onPathChange() {},
    onViewChange: (n: Note): void => { this.views.push({ view: n.viewState(), mode: n.modeOverride, lang: n.langOverride, outline: n.outlineOverride, outlineSide: n.outlineSideOverride, prefs: n.prefOverrides() }) },
    getMarkdownMode: () => this.markdownMode, getCodeMode: () => this.codeMode, getModeSwitcher: () => this.modeSwitcher, openLink() {},
    getOutline: () => this.outlineShape, getOutlineSide: () => this.outlineSide,
    getBigHeadings: () => this.bigHeadings, getRichFont: () => this.richFont, getRichWidth: () => this.richWidth, getFitNarrow: () => this.fitNarrow, getCollapseFrontmatter: () => this.collapseFrontmatter,
    awaits: (n: Note): Promise<'removed' | 'waiting'> | undefined => this.awaits?.(n.path),
    keepBeside: async (n: Note, text: string): Promise<{ ok: true } | { ok: false; message: string }> => {
      const r = this.onBeside ? await this.onBeside() : { ok: true as const }
      if (r.ok) this.besides.push({ path: n.path, text })
      return r
    },
    askConflict: (): Promise<Choice> => {
      if (this.onAsk) return this.onAsk()
      const g = gate<Choice>()
      this.questions.push(g)
      return g.promise
    },
  }

  /** Which missing files the host awaits (none while unset). */
  awaits: ((path: string) => Promise<'removed' | 'waiting'> | undefined) | undefined

  /** The files made by "guardar as duas", in order; `onBeside` replaces it while set. */
  readonly besides: { path: string; text: string }[] = []
  onBeside: (() => Promise<{ ok: true } | { ok: false; message: string }>) | undefined

  /** A note that has just been built: its file is still being read. */
  build(path = this.path, extra: Record<string, unknown> = {}): Note {
    const n = new NotePanel(this.host)
    const api = { id: `note:${++seq}`, isActive: false, onDidActiveChange: () => none, setTitle() {} }
    n.init({ api, params: { note: { path, ...extra } } })
    this.open.add(n)
    return n
  }

  async note(path = this.path, extra: Record<string, unknown> = {}): Promise<Note> {
    const n = this.build(path, extra)
    await drain()
    return n
  }

  /** The file changed on disk and main says so. */
  async outside(n: Note, text: string): Promise<void> {
    this.disk.set(n.path, text)
    void n.onExternalChange()
    await drain()
  }

  /** A note over `first` with `typed` pending and the question open about `theirs`. */
  async conflict(first = 'first', typed = 'mine', theirs = 'theirs'): Promise<Note> {
    this.disk.set(this.path, first)
    const n = await this.note()
    typeIn(n, typed)
    await this.outside(n, theirs)
    return n
  }

  /** The person answers the last question, before any pending timer runs. */
  async answer(choice: Choice): Promise<void> {
    this.questions.at(-1)!.open(choice)
    await drain()
  }

  get onDisk(): string | undefined { return this.disk.get(this.path) }

  closeAll(): void { for (const n of this.open) n.dispose() }
}

/**
 * The person types in the note's editor, whichever draws it: its whole text becomes `text`. A markdown note that was not
 * read has no editor yet: there is nothing to type into.
 */
export function typeIn(n: Note, text: string): void {
  if (n.md) n.md.type(text)
  else n.editor?.type(text)
}

/** The shared model of a file (what other tabs, a reload or a search change). */
export function modelOf(path: string): FakeModel {
  const m = models.get(uriOf(path).toString())
  if (!m) throw new Error(`sem modelo para ${path}`)
  return m
}

/** The texts a note shows over its editor (nothing while the state card is hidden). */
export function shownTexts(n: Note): string[] { return messages(n).flatMap(e => e.shown()).map(e => e.textContent).filter(t => t !== '') }

/** What the note says over its editor: its children but the strip (the file, the counters and the modes, always there). */
function messages(n: Note): FakeElement[] { return n.element.children.filter(c => c !== n.strip.root && c !== n.strip.foot) }

/** The strip's mode buttons, wherever the switcher is (an empty list when it is not drawn). */
export function modeButtons(n: Note): FakeElement[] {
  return [n.strip.root, n.strip.foot].flatMap(r => r.shown()).filter(e => e.tag === 'button' && e.dataset.mode !== undefined)
}

/** The state card that lies over the editor shows (the styles that place it are the app's: only its use is seen here). */
export function covered(n: Note): boolean {
  return n.element.children.some(e => e.className === 'note-state' && !e.hidden && e.style.position !== 'static')
}

export function shownButton(n: Note, label: string): FakeElement | undefined {
  return messages(n).flatMap(e => e.shown()).find(e => e.tag === 'button' && e.textContent === label)
}
