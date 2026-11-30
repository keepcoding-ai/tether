// The real NotePanel (app/renderer/note-panel.ts) under plain Node, over a disk the test holds. Only what needs a browser
// is replaced: Monaco (text models shared by uri, as Monaco shares them, and editors that tell their changes), the link
// menu, the icons and the few DOM calls the panel makes. Timers are the test's: `mock.timers` with 'setTimeout' alone.
import { mock } from 'node:test'
import { registerHooks } from 'node:module'

export type Read = { ok: true; text: string; mtimeMs: number } | { ok: false; missing: boolean; message: string }
export type Written = { ok: true; mtimeMs: number } | { ok: false; message: string }
export type Choice = 'keep' | 'reload' | undefined

/** What the tests use of a NotePanel (its own types need the DOM and Monaco). */
export interface Note {
  id: string
  path: string
  readonly text: string
  readonly dirty: boolean
  readonly isReady: boolean
  readonly element: FakeElement
  readonly editor: FakeEditor | undefined
  init(params: unknown): void
  save(): Promise<void>
  saveAs(path: string): Promise<boolean>
  settle(): Promise<boolean>
  flush(): void
  focus(): void
  setPath(path: string): void
  onExternalChange(): Promise<void>
  snapshot(): { text: string; savedText: string; dirty: boolean; error: string | undefined }
  dispose(): void
}

type Listener = () => void
const none = { dispose() {} }

export class FakeElement {
  className = ''
  textContent = ''
  hidden = false
  type = ''
  clientHeight = 100
  readonly dataset: Record<string, string> = {}
  readonly style: Record<string, string> = {}
  readonly children: FakeElement[] = []
  private readonly listeners = new Map<string, Listener[]>()
  readonly tag: string
  focusCount = 0
  constructor(tag: string) { this.tag = tag }
  append(...nodes: FakeElement[]): void { this.children.push(...nodes) }
  setAttribute(): void {}
  querySelector(): null { return null }
  addEventListener(type: string, fn: Listener): void { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]) }
  focus(): void { this.focusCount++ }
  click(): void { for (const fn of this.listeners.get('click') ?? []) fn() }
  /** This element and everything under it that shows (nothing under a hidden one). */
  shown(): FakeElement[] { return this.hidden ? [] : [this, ...this.children.flatMap(c => c.shown())] }
}

class FakeModel {
  readonly uri: { toString(): string }
  private value: string
  readonly listeners = new Set<Listener>()
  constructor(value: string, uri: { toString(): string }) { this.value = value; this.uri = uri; models.set(uri.toString(), this) }
  getValue(): string { return this.value }
  setValue(text: string): void { this.value = text; for (const fn of [...this.listeners]) fn() }
  getLanguageId(): string { return 'markdown' }
  getFullModelRange(): object { return {} }
  getLineCount(): number { return this.value.split('\n').length }
  getLineMaxColumn(): number { return 1 }
  dispose(): void { models.delete(this.uri.toString()) }
}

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
  executeEdits(_source: string, edits: { text: string }[]): void { for (const e of edits) this.type(e.text) }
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

const uriOf = (path: string): { toString(): string } => ({ toString: () => `file:///${path.replace(/\\/g, '/')}` })
const monaco = {
  Uri: { file: uriOf },
  KeyMod: { Alt: 0 }, KeyCode: { KeyZ: 0 },
  editor: {
    getModel: (uri: { toString(): string }) => models.get(uri.toString()) ?? null,
    createModel: (text: string, _language: unknown, uri: { toString(): string }) => new FakeModel(text, uri),
    create: (_host: unknown, options: Record<string, unknown>) => new FakeEditor(options),
    getEditors: () => [...editors],
    CursorChangeReason: { Explicit: 3 },
  },
}

const g = globalThis as unknown as Record<string, unknown>
g.__noteRig = { monaco }
g.document = { createElement: (tag: string) => new FakeElement(tag), activeElement: null }
g.requestAnimationFrame = (fn: () => void) => { fn(); return 0 }

const source = (code: string): string => `data:text/javascript,${encodeURIComponent(code)}`
const STUBS: Record<string, string> = {
  './monaco.ts': source('export const monaco = globalThis.__noteRig.monaco; export const defineTheme = () => "t"; export const THEME_NAME = "t"'),
  './monaco-links.ts': source('export const installNoteLinkMenu = () => {}'),
  './icons.ts': source('export const setIcon = () => {}'),
}
registerHooks({
  resolve: (specifier, context, next) => {
    const stub = context.parentURL?.endsWith('/app/renderer/note-panel.ts') ? STUBS[specifier] : undefined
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
  /** A path of this rig's own (Monaco's models are global). */
  readonly path = `C:\\notes\\${++seq}\\a.md`

  readDisk(path: string): Read {
    const text = this.disk.get(path)
    return text === undefined ? { ok: false, missing: true, message: 'ENOENT' } : { ok: true, text, mtimeMs: 0 }
  }

  readonly host = {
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
    getWordWrap: () => true, toggleWordWrap() {}, getMinimap: () => false, getLineNumbers: () => true,
    saveAsFailed: async (message: string): Promise<void> => { this.saveAsFailures.push(message) },
    onFocus() {}, onViewChange() {}, onDirtyChange() {}, onSourceChange() {}, onScroll() {}, onPathChange() {},
    askConflict: (): Promise<Choice> => {
      if (this.onAsk) return this.onAsk()
      const g = gate<Choice>()
      this.questions.push(g)
      return g.promise
    },
  }

  /** A note that has just been built: its file is still being read. */
  build(path = this.path): Note {
    const n = new NotePanel(this.host)
    const api = { id: `note:${++seq}`, isActive: false, onDidActiveChange: () => none, setTitle() {} }
    n.init({ api, params: { note: { path } } })
    this.open.add(n)
    return n
  }

  async note(path = this.path): Promise<Note> {
    const n = this.build(path)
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
    n.editor!.type(typed)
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

/** The texts a note shows over its editor (nothing while the state card is hidden). */
export function shownTexts(n: Note): string[] { return n.element.shown().map(e => e.textContent).filter(t => t !== '') }

/** The state card that lies over the editor shows (the styles that place it are the app's: only its use is seen here). */
export function covered(n: Note): boolean {
  return n.element.children.some(e => e.className === 'note-state' && !e.hidden && e.style.position !== 'static')
}

export function shownButton(n: Note, label: string): FakeElement | undefined {
  return n.element.shown().find(e => e.tag === 'button' && e.textContent === label)
}
