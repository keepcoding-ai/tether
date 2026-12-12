// The markdown note editor: one CodeMirror 6 view, three modes over the same text (raw, formatted, rich).
// A mode switch reconfigures a single compartment: document, selection, undo history and the line at the top stay.
// Lines and columns given to and reported by the editor are 1-based, except topLine/scrollToLine, which use a
// 0-based fractional source line (2.5 = halfway through the third line).
import { Compartment, EditorSelection, EditorState, Prec, type Extension, type StateEffect } from '@codemirror/state'
import { EditorView, crosshairCursor, drawSelection, dropCursor, keymap, lineNumbers, rectangularSelection, type Command } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentLess, indentMore } from '@codemirror/commands'
import { indentUnit } from '@codemirror/language'
import { markdownKeymap } from '@codemirror/lang-markdown'
import { codeTokensFacet, collapseFrontmatterFacet, collapseFrontmatterSpec, colorizeFacet, modeExtension, refreshCodeTokens, widgetKitFacet } from './decorate.ts'
import type { CodeTokens } from './code-tokens.ts'
import { FLASH_MS, clearFlashEffect, createFlashTimer, flashExtension, isFlashing } from './flash.ts'
import { gotoMatchSpec, searchExtension, searchStateOf, setSearchSpec, type MdSearchOptions } from './find.ts'
import { linksExtension, linkUnderPointer, type MdLinks } from './links.ts'
import { fractionalLineAt, minimapExtension } from './minimap.ts'
import { revealField, setPointerHeld } from './reveal.ts'
import { changeOrigin, changesOf, externalSpec, headings, mdLanguageSupport, type Colorize, type MdChange, type MdLinkTarget } from './syntax.ts'
import { createWidgetKit } from './widgets.ts'

export type MdMode = 'raw' | 'formatted' | 'rich'
export interface MdAppearance { fontFamily: string; fontSize: number; fontWeight: string | number; lineHeight: number; ligatures: boolean }
export interface MdEditorOptions {
  text: string
  mode: MdMode
  appearance: MdAppearance
  wordWrap: boolean
  lineNumbers: boolean
  /** The minimap column at the right (minimap.ts); absent: off. */
  minimap?: boolean
  /** Grow with the text instead of filling the parent (root class `md-fit`); the minimap is forced off. Absent: today's behaviour. */
  fitContent?: boolean
  bigHeadings: boolean
  richFont: 'ui' | 'serif'
  /** Maximum width of the rich text column, px; null: the whole width. */
  richWidth: number | null
  /** False with a fixed `richWidth`: the column keeps that width and the editor scrolls sideways when narrower. */
  fitNarrow: boolean
  onChange(change: { text(): string; changes: MdChange[]; origin: 'user' | 'external' }): void
  onSelection?(sel: { line: number; column: number; selected: number }): void
  onScroll?(): void
  onFocus?(): void
  onBlur?(): void
  /** Colourer of fenced code (offsets relative to the code); a small built-in one covers a few languages. */
  colorize?: Colorize
  /** Asynchronous colourer of fenced code (code-tokens.ts), tried first; while it answers, the one above covers. */
  codeTokens?: CodeTokens
  /** The app's links (links.ts): the finder of loose links, what a gesture on a link does, its tip. */
  links?: MdLinks
  /** Rich mode: the frontmatter folded to one line (absent: unfolded). The other modes ignore it. */
  collapseFrontmatter?: boolean
  /** A press on the frontmatter fold asks for `collapsed`; the editor changes nothing until the host calls setCollapseFrontmatter. */
  onToggleFrontmatter?(collapsed: boolean): void
}
export interface MdEditor {
  readonly dom: HTMLElement
  getText(): string
  /**
   * Apply an edit that did not come from typing (disk reload, another tab, search replace). Undoable, keeps cursor; must not fire onChange with origin 'user'.
   * With `flash` (a disk reload) the lines that now hold new text flash for a moment, in the three modes; the view does not scroll.
   */
  applyExternal(changes: MdChange[] | { fullText: string }, opts?: { flash?: boolean }): void
  setMode(m: MdMode): void
  getMode(): MdMode
  setAppearance(a: MdAppearance): void
  setWordWrap(b: boolean): void
  setLineNumbers(b: boolean): void
  setMinimap(b: boolean): void
  setBigHeadings(b: boolean): void
  setRichFont(f: 'ui' | 'serif'): void
  setRichWidth(px: number | null): void
  setFitNarrow(b: boolean): void
  setCollapseFrontmatter(b: boolean): void
  setReadOnly(b: boolean): void
  /** 0-based fractional source line at the top of the viewport. */
  topLine(): number
  scrollToLine(line: number): void
  /** Select (1-based lines and columns) and center. */
  reveal(line: number, column?: number, endLine?: number, endColumn?: number): void
  getViewState(): unknown
  restoreViewState(s: unknown): void
  headings(): { level: number; text: string; line: number }[]
  /** The text of the main selection (empty when it is only a cursor). */
  selectedText(): string
  /** Find (find.ts): looks for `query` (literal) in the whole text, marks every match and makes the first from the cursor the current one; returns how many. The selection stays. An empty query clears. */
  setSearch(query: string, opts: MdSearchOptions): number
  /** Selects match `index` (wrapping round), scrolls it to the middle and makes it the current one; returns its index (-1: no matches). Does not take the focus. */
  gotoMatch(index: number): number
  /** How many matches the search has and which is the current one (-1 when none). */
  searchState(): { count: number; current: number }
  clearSearch(): void
  /** Colour the fenced code again from scratch (the colours `codeTokens` names changed, as on a theme switch). */
  refreshCodeTokens(): void
  focus(): void
  hasFocus(): boolean
  layout(): void
  dispose(): void
}

const LIST_LINE = /^(\s*)([-*+]|\d{1,9}[.)])([ \t]|$)/

/** Tab and Shift+Tab on list lines nest by the width of the line's own marker ("- " 2, "1. " 3); elsewhere they indent. */
function listIndent(dir: 1 | -1): Command {
  return view => {
    const { state } = view
    if (state.readOnly) return false
    const lines = new Map<number, number>()
    for (const r of state.selection.ranges) {
      for (let n = state.doc.lineAt(r.from).number; n <= state.doc.lineAt(r.to).number; n++) {
        const m = LIST_LINE.exec(state.doc.line(n).text)
        if (!m) return dir > 0 ? indentMore(view) : indentLess(view)
        lines.set(n, m[2]!.length + 1)
      }
    }
    const changes: MdChange[] = []
    for (const [n, width] of lines) {
      const line = state.doc.line(n)
      if (dir > 0) changes.push({ from: line.from, to: line.from, insert: ' '.repeat(width) })
      else {
        const ws = /^[ \t]*/.exec(line.text)![0].length
        const cut = Math.min(ws, width)
        if (cut) changes.push({ from: line.from, to: line.from + cut, insert: '' })
      }
    }
    if (changes.length) view.dispatch({ changes, userEvent: dir > 0 ? 'input.indent' : 'delete.dedent' })
    return true
  }
}

const RICH_FONTS = { ui: 'var(--ui, "Segoe UI", system-ui, sans-serif)', serif: 'Georgia, "Iowan Old Style", "Palatino Linotype", "Times New Roman", serif' }

/** The root's class and custom properties for a mode and the look options: what the stylesheet (md-editor.css) reads. Pure. */
export function rootLook(look: { mode: MdMode; bigHeadings: boolean; richFont: 'ui' | 'serif'; richWidth: number | null; fitNarrow: boolean; fitContent?: boolean }): { className: string; vars: Record<string, string> } {
  return {
    className: `md-editor md-mode-${look.mode}` + (look.bigHeadings ? ' md-big-headings' : '') + (!look.fitNarrow && look.richWidth !== null ? ' md-rich-fixed' : '') + (look.fitContent ? ' md-fit' : ''),
    vars: { '--md-rich-font': RICH_FONTS[look.richFont], '--md-rich-width': look.richWidth === null ? 'none' : `${look.richWidth}px` },
  }
}

interface ViewStateV1 { v: 1; selection: unknown; top: number }

export function createMarkdownEditor(parent: HTMLElement, opts: MdEditorOptions): MdEditor {
  const doc = parent.ownerDocument
  const win = doc.defaultView ?? window
  let mode: MdMode = opts.mode
  let wordWrap = opts.wordWrap
  let bigHeadings = opts.bigHeadings
  let richFont = opts.richFont
  let richWidth = opts.richWidth
  let fitNarrow = opts.fitNarrow
  const fitContent = opts.fitContent === true
  let minimap = opts.minimap === true && !fitContent
  let collapseFm = opts.collapseFrontmatter === true
  const modeC = new Compartment(), wrapC = new Compartment(), gutterC = new Compartment(), readOnlyC = new Compartment(), minimapC = new Compartment(), fmC = new Compartment()

  const root = doc.createElement('div')
  parent.append(root)
  const paintRoot = () => {
    const look = rootLook({ mode, bigHeadings, richFont, richWidth, fitNarrow, fitContent })
    root.className = look.className + (minimap ? ' md-has-minimap' : '')
    for (const [name, value] of Object.entries(look.vars)) root.style.setProperty(name, value)
  }
  const applyAppearance = (a: MdAppearance) => {
    root.style.setProperty('--md-font', a.fontFamily)
    root.style.setProperty('--md-size', `${a.fontSize}px`)
    root.style.setProperty('--md-weight', String(a.fontWeight))
    root.style.setProperty('--md-line-height', String(a.lineHeight))
    root.style.setProperty('--md-ligatures', a.ligatures ? 'contextual' : 'none')
  }
  paintRoot()
  applyAppearance(opts.appearance)

  let disposed = false
  const kit = createWidgetKit({ link: (t, e) => opts.links?.gesture(t, e) === true, tip: t => opts.links?.tip?.(t), toggleFrontmatter: c => opts.onToggleFrontmatter?.(c) })
  const wrapExt = () => (wordWrap || mode === 'rich' ? EditorView.lineWrapping : [])

  // The held-button freeze (reveal.ts): set on a primary-button press in the content, released on any button up.
  let releasePointer: (() => void) | null = null
  const holdPointer = (view: EditorView) => {
    if (releasePointer) return
    const up = () => {
      win.removeEventListener('mouseup', up, true)
      win.removeEventListener('blur', up)
      releasePointer = null
      view.dispatch({ effects: setPointerHeld.of(false) })
    }
    releasePointer = up
    win.addEventListener('mouseup', up, true)
    win.addEventListener('blur', up)
    view.dispatch({ effects: setPointerHeld.of(true) })
  }

  // Every gesture on a link (Ctrl+click, the middle button, the context menu) is the host's to read (links.ts MdLinks.gesture);
  // a press that is not a link gesture stays the text's own (caret, selection).
  const overLink = (e: MouseEvent, view: EditorView) => (opts.links ? linkUnderPointer(view, e) : null)
  const pointer = EditorView.domEventHandlers({
    mousedown(e, view) {
      if (e.button === 1) {
        // The middle press would start the system's autoscroll; the link opens on its auxclick.
        if (!overLink(e, view)) return false
        e.preventDefault()
        return true
      }
      if (e.button !== 0) return false
      const link = overLink(e, view)
      if (link && opts.links!.gesture(link, e)) {
        e.preventDefault()
        return true
      }
      if (mode === 'rich') holdPointer(view)
      return false
    },
    auxclick(e, view) {
      const link = e.button === 1 ? overLink(e, view) : null
      if (!link || !opts.links!.gesture(link, e)) return false
      e.preventDefault()
      return true
    },
    contextmenu(e, view) {
      const link = overLink(e, view)
      if (!link || !opts.links!.gesture(link, e)) return false
      e.preventDefault()
      e.stopPropagation()
      return true
    },
  })

  // While the link key is held the pointer is a hand over a link and the link is underlined (md-editor.css .md-link-key).
  const setLinkKey = (on: boolean) => root.classList.toggle('md-link-key', on)
  const linkKeyOf = (ev: { ctrlKey: boolean; metaKey: boolean }) => opts.links?.isLinkKey?.(ev) === true
  const onMove = (e: MouseEvent) => setLinkKey(linkKeyOf(e))
  const onLeave = () => setLinkKey(false)
  const onKey = (e: KeyboardEvent) => { if (root.matches(':hover')) setLinkKey(linkKeyOf(e)) }
  root.addEventListener('mousemove', onMove)
  root.addEventListener('mouseleave', onLeave)
  win.addEventListener('keydown', onKey, true)
  win.addEventListener('keyup', onKey, true)

  // The minimap scrolls through the editor's own line scroll (defined below; called only on a pointer gesture).
  const minimapExt = () => minimapExtension({ scrollToLine: line => scrollToLine(line) })

  const listener = EditorView.updateListener.of(u => {
    for (const tr of u.transactions) {
      if (!tr.docChanged) continue
      const state = tr.state
      opts.onChange({ text: () => state.doc.toString(), changes: changesOf(tr), origin: changeOrigin(tr) })
    }
    if ((u.selectionSet || u.docChanged) && opts.onSelection) {
      const sel = u.state.selection
      const head = sel.main.head
      const line = u.state.doc.lineAt(head)
      opts.onSelection({ line: line.number, column: head - line.from + 1, selected: sel.ranges.reduce((s, r) => s + r.to - r.from, 0) })
    }
    if (u.focusChanged) (u.view.hasFocus ? opts.onFocus : opts.onBlur)?.()
  })

  const extensions: Extension = [
    history(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    EditorView.clickAddsSelectionRange.of(e => e.altKey && !e.shiftKey),
    rectangularSelection({ eventFilter: e => e.altKey && e.shiftKey }),
    crosshairCursor({ key: 'Alt' }),
    indentUnit.of('  '),
    mdLanguageSupport(),
    Prec.high(keymap.of([...markdownKeymap, { key: 'Tab', run: listIndent(1), shift: listIndent(-1) }])),
    keymap.of([...defaultKeymap, ...historyKeymap]),
    revealField,
    flashExtension,
    searchExtension,
    widgetKitFacet.of(kit),
    opts.colorize ? colorizeFacet.of(opts.colorize) : [],
    opts.codeTokens ? codeTokensFacet.of(opts.codeTokens) : [],
    pointer,
    opts.links ? linksExtension(opts.links) : [],
    listener,
    EditorView.contentAttributes.of({ spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off' }),
    modeC.of(modeExtension(mode)),
    wrapC.of(wrapExt()),
    gutterC.of(opts.lineNumbers ? lineNumbers() : []),
    readOnlyC.of([]),
    minimapC.of(minimap ? minimapExt() : []),
    fmC.of(collapseFrontmatterFacet.of(collapseFm)),
  ]

  const view = new EditorView({ parent: root, state: EditorState.create({ doc: opts.text, extensions }) })
  // The marks of a reload go after FLASH_MS (the stylesheet's fade), however many reloads came meanwhile.
  const flashTimer = createFlashTimer(win, () => { if (!disposed && isFlashing(view.state)) view.dispatch({ effects: clearFlashEffect }) }, FLASH_MS)
  const onScroll = () => opts.onScroll?.()
  view.scrollDOM.addEventListener('scroll', onScroll, { passive: true })

  const clamp01 = (x: number) => Math.min(1, Math.max(0, x))
  const docTopY = (v: EditorView) => v.scrollDOM.getBoundingClientRect().top - v.documentTop
  /**
   * A layout change (mode, appearance, wrapping) keeps the text at the top edge where it was: CodeMirror's scroll
   * snapshot (the top position and its pixel offset) is taken before the change and dispatched with it.
   */
  const keepTop = (change: () => StateEffect<unknown>[] | void) => {
    const snapshot = view.scrollSnapshot()
    const effects = change() ?? []
    view.dispatch({ effects: [...effects, snapshot] })
  }
  /**
   * Scroll so the document y given by `target` (read after layout) is at the top edge. Heights of lines far from the
   * viewport are estimates until drawn, so the correction repeats (a few frames at most) until it holds; a target
   * that cannot be measured yet (null) is first brought into view.
   */
  const scrollKey = {}
  const scrollTo = (pos: number, target: (v: EditorView) => number | null, effects: StateEffect<unknown>[] = []) => {
    // The scroll effect replaces any scroll still pending (a reveal just before), and makes the target region drawn.
    view.dispatch({ effects: [...effects, EditorView.scrollIntoView(pos, { y: 'start', yMargin: 0 })] })
    const pass = (left: number) => disposed ? undefined : view.requestMeasure({
      key: scrollKey,
      read: v => target(v),
      write: (y, v) => {
        if (y === null) {
          if (left > 0) {
            v.dispatch({ effects: EditorView.scrollIntoView(pos, { y: 'start', yMargin: 0 }) })
            win.requestAnimationFrame(() => pass(left - 1))
          }
          return
        }
        const delta = y - docTopY(v)
        if (Math.abs(delta) > 0.5) {
          v.scrollDOM.scrollTop += delta
          if (left > 0) win.requestAnimationFrame(() => pass(left - 1))
        }
      },
    })
    pass(3)
  }
  const topLine = (): number => fractionalLineAt(view, Math.max(0, docTopY(view)))
  const scrollToLine = (line: number) => {
    const d = view.state.doc
    const n = Math.min(d.lines, Math.max(1, Math.floor(line) + 1))
    const frac = clamp01(line - (n - 1))
    const pos = d.line(n).from
    scrollTo(pos, v => {
      const block = v.lineBlockAt(pos)
      const first = v.state.doc.lineAt(block.from).number, last = v.state.doc.lineAt(block.to).number
      // A block of several source lines is a rendered table: the fraction runs over all of them.
      return block.top + block.height * clamp01((n - first + frac) / (last - first + 1))
    })
  }
  const posOf = (line: number, column = 1): number => {
    const d = view.state.doc
    const l = d.line(Math.min(d.lines, Math.max(1, Math.floor(line))))
    return Math.min(l.to, l.from + Math.max(0, Math.floor(column) - 1))
  }
  const clampedSelection = (json: unknown): EditorSelection | null => {
    try {
      const sel = EditorSelection.fromJSON(json)
      const len = view.state.doc.length
      return EditorSelection.create(sel.ranges.map(r => EditorSelection.range(Math.min(r.anchor, len), Math.min(r.head, len))), sel.mainIndex)
    } catch {
      return null
    }
  }

  return {
    dom: root,
    getText: () => view.state.doc.toString(),
    applyExternal(changes, o) {
      const spec = externalSpec(view.state, changes, o?.flash === true)
      if (!spec) return
      view.dispatch(spec)
      if (isFlashing(view.state)) flashTimer.restart()
    },
    setMode(m) {
      if (m === mode) return
      keepTop(() => {
        mode = m
        paintRoot()
        return [modeC.reconfigure(modeExtension(m)), wrapC.reconfigure(wrapExt())]
      })
    },
    getMode: () => mode,
    setAppearance(a) {
      keepTop(() => applyAppearance(a))
    },
    setWordWrap(b) {
      keepTop(() => {
        wordWrap = b
        return [wrapC.reconfigure(wrapExt())]
      })
    },
    setLineNumbers(b) {
      view.dispatch({ effects: gutterC.reconfigure(b ? lineNumbers() : []) })
    },
    setMinimap(b) {
      if (fitContent || b === minimap) return
      keepTop(() => {
        minimap = b
        paintRoot()
        return [minimapC.reconfigure(b ? minimapExt() : [])]
      })
    },
    setBigHeadings(b) {
      if (b === bigHeadings) return
      keepTop(() => {
        bigHeadings = b
        paintRoot()
      })
    },
    setRichFont(f) {
      if (f === richFont) return
      keepTop(() => {
        richFont = f
        paintRoot()
      })
    },
    setRichWidth(px) {
      if (px === richWidth) return
      keepTop(() => {
        richWidth = px
        paintRoot()
      })
    },
    setFitNarrow(b) {
      if (b === fitNarrow) return
      keepTop(() => {
        fitNarrow = b
        paintRoot()
      })
    },
    setCollapseFrontmatter(b) {
      if (b === collapseFm) return
      // Not keepTop: CodeMirror's scroll snapshot anchors on a position, and the folded block's anchor is its end, so
      // unfolding would bring the closing fence to the top. The fractional source line maps through the block instead.
      const top = topLine()
      collapseFm = b
      view.dispatch(collapseFrontmatterSpec(view.state, fmC, b))
      scrollToLine(top)
    },
    setReadOnly(b) {
      view.dispatch({ effects: readOnlyC.reconfigure(b ? EditorState.readOnly.of(true) : []) })
    },
    topLine,
    scrollToLine,
    reveal(line, column, endLine, endColumn) {
      const anchor = posOf(line, column ?? 1)
      const head = endLine !== undefined ? posOf(endLine, endColumn ?? 1) : anchor
      view.dispatch({ selection: EditorSelection.single(anchor, head), effects: EditorView.scrollIntoView(EditorSelection.range(anchor, head), { y: 'center' }) })
    },
    getViewState: (): ViewStateV1 => ({ v: 1, selection: view.state.selection.toJSON(), top: topLine() }),
    restoreViewState(s) {
      const vs = s as Partial<ViewStateV1> | null
      if (!vs || vs.v !== 1) return
      const sel = clampedSelection(vs.selection)
      if (sel) view.dispatch({ selection: sel })
      if (typeof vs.top === 'number') scrollToLine(vs.top)
    },
    headings: () => headings(view.state),
    selectedText: () => view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to),
    setSearch(query, searchOpts) {
      view.dispatch(setSearchSpec(query, searchOpts))
      return searchStateOf(view.state).matches.length
    },
    gotoMatch(index) {
      const to = gotoMatchSpec(view.state, index)
      if (!to) return -1
      view.dispatch(to.spec)
      return to.index
    },
    searchState() {
      const s = searchStateOf(view.state)
      return { count: s.matches.length, current: s.current }
    },
    clearSearch() {
      if (searchStateOf(view.state).query) view.dispatch(setSearchSpec('', { caseSensitive: false }))
    },
    refreshCodeTokens: () => refreshCodeTokens(view),
    focus: () => view.focus(),
    hasFocus: () => view.hasFocus,
    layout: () => view.requestMeasure(),
    dispose() {
      disposed = true
      flashTimer.dispose()
      releasePointer?.()
      win.removeEventListener('keydown', onKey, true)
      win.removeEventListener('keyup', onKey, true)
      view.scrollDOM.removeEventListener('scroll', onScroll)
      view.destroy()
      root.remove()
    },
  }
}

export type { MdSearchOptions } from './find.ts'
export type { CodeLineTokens, CodeTokens } from './code-tokens.ts'
export type { Colorize, MdChange, MdLinkTarget, MdToken } from './syntax.ts'
export type { MdFoundLink, MdLinks } from './links.ts'
