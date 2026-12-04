// The markdown editor's minimap: a narrow column at the right that draws the whole document in miniature (one bar per
// source line: its indentation and length, coloured by what the line is) with the visible region over it; a press or a
// drag scrolls the editor there. The document always fits the column: a line gets at most MAX_LINE_PX, less when the
// document is long (fractional heights merge into shades). Drawing is on a canvas; the visible region is a positioned
// element, so a scroll moves one element in an animation frame and never repaints the canvas. A document change repaints
// at most once per REPAINT_MS. Colours are the editor's own tokens (md-editor.css), read again when the theme changes.
// The pure geometry and line classification are exported for the tests.
import { ViewPlugin, type EditorView, type PluginValue, type ViewUpdate } from '@codemirror/view'

/** The column's width, px (Monaco's minimap in a note without characters is about as wide). */
export const MINIMAP_WIDTH = 72
/** Tallest bar a line gets, px, when the document is short. */
export const MAX_LINE_PX = 3
/** Smallest height of the visible region, px, so it can always be grabbed. */
export const MIN_VIEW_PX = 8
/** Columns of text the column's width stands for; longer lines are cut there. */
export const MAP_COLUMNS = 100
const REPAINT_MS = 120

export type LineKind = 'blank' | 'text' | 'h1' | 'h2' | 'h3' | 'h4' | 'fence' | 'fm' | 'quote' | 'list' | 'rule'
export interface LineSummary { kind: LineKind; indent: number; length: number }

const HEADING = /^ {0,3}(#{1,6})(?:[ \t]|$)/
const FENCE = /^ {0,3}(`{3,}|~{3,})/
const LIST = /^\s*(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/
const QUOTE = /^ {0,3}>/
const SETEXT = /^ {0,3}(=+|-+)[ \t]*$/
const RULE =/^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/

/** What each source line is, for its colour, with its indentation and visible length (tabs count 2). Pure; one pass. */
export function classifyLines(lines: Iterable<string>): LineSummary[] {
  const out: LineSummary[] = []
  let fence: string | null = null
  let fm = false
  let first = true
  for (const raw of lines) {
    const text = raw.replace(/\t/g, '  ')
    const indent = /^ */.exec(text)![0].length
    const length = text.trimEnd().length - indent
    let kind: LineKind
    if (first && text.trimEnd() === '---') { fm = true; kind = 'fm' }
    else if (fm) { kind = 'fm'; if (/^(?:---|\.\.\.)\s*$/.test(text)) fm = false }
    else if (fence) { kind = 'fence'; const m = FENCE.exec(text); if (m && m[1]![0] === fence[0] && m[1]!.length >= fence.length && !text.slice(m[0].length).trim()) fence = null }
    else if (FENCE.test(text)) { kind = 'fence'; fence = FENCE.exec(text)![1]! }
    else if (length === 0) kind = 'blank'
    else {
      const h = HEADING.exec(text)
      const setext = SETEXT.exec(text)
      const prev = out.at(-1)
      // "Title" over a line of = or - is a heading of level 1 or 2: both lines take its colour.
      if (setext && prev?.kind === 'text') { kind = setext[1]![0] === '=' ? 'h1' : 'h2'; prev.kind = kind }
      else if (h) kind = (`h${Math.min(4, h[1]!.length)}`) as LineKind
      else if (RULE.test(text)) kind = 'rule'
      else if (QUOTE.test(text)) kind = 'quote'
      else if (LIST.test(text)) kind = 'list'
      else kind = 'text'
    }
    first = false
    out.push({ kind, indent, length: Math.max(0, length) })
  }
  return out
}

/** Height of one line's bar so the whole document fits `mapHeight` (never taller than MAX_LINE_PX). Pure. */
export function lineHeightFor(lines: number, mapHeight: number): number {
  if (lines <= 0 || mapHeight <= 0) return MAX_LINE_PX
  return Math.min(MAX_LINE_PX, mapHeight / lines)
}

/** The visible region in the column: source lines [top, bottom) (0-based, fractional) at `lineHeight` px each. Pure. */
export function viewRect(top: number, bottom: number, lineHeight: number, mapHeight: number): { y: number; height: number } {
  const height = Math.min(mapHeight, Math.max(MIN_VIEW_PX, (bottom - top) * lineHeight))
  const y = Math.min(Math.max(0, top * lineHeight), Math.max(0, mapHeight - height))
  return { y, height }
}

/** The 0-based fractional source line drawn at column y, within the document. Pure. */
export function lineAtY(y: number, lineHeight: number, lines: number): number {
  if (lineHeight <= 0) return 0
  return Math.min(Math.max(0, lines - 1), Math.max(0, y / lineHeight))
}

/**
 * The line to put at the editor's top for a press or drag at column y. `grab` is where in the visible region the press
 * held it (px from its top); a press outside the region holds it by its middle, so the region centres on the pointer. Pure.
 */
export function topLineForPointer(y: number, grab: number, lineHeight: number, lines: number): number {
  return lineAtY(Math.max(0, y - grab), lineHeight, lines)
}

/** The 0-based fractional source line at document height `docY` (a block of several lines, a rendered table, is shared out). */
export function fractionalLineAt(view: EditorView, docY: number): number {
  const d = view.state.doc
  const block = view.lineBlockAtHeight(Math.max(0, docY))
  const first = d.lineAt(block.from).number, last = d.lineAt(block.to).number
  const frac = block.height > 0 ? Math.min(1, Math.max(0, (docY - block.top) / block.height)) : 0
  return first - 1 + frac * (last - first + 1)
}

type Palette = Record<LineKind, string>
const TOKEN_OF: Record<LineKind, string> = {
  blank: '--fg-dim', text: '--fg-dim', list: '--fg-dim', rule: '--fg-dim',
  h1: '--md-h1', h2: '--md-h2', h3: '--md-h3', h4: '--md-h4', fence: '--md-code', fm: '--md-fm', quote: '--md-quote',
}
const HEADINGS: ReadonlySet<LineKind> = new Set(['h1', 'h2', 'h3', 'h4'])

/** Host of the minimap: what the editor gives it (the top-line arithmetic and the scroll it already has). */
export interface MinimapHost {
  scrollToLine(line: number): void
}

/** The minimap as a view plugin: present while on, gone (with its element) when the compartment drops it. */
export function minimapExtension(host: MinimapHost) {
  return ViewPlugin.define(view => new Minimap(view, host))
}

class Minimap implements PluginValue {
  private readonly el: HTMLElement
  private readonly canvas: HTMLCanvasElement
  private readonly region: HTMLElement
  private readonly probe: HTMLElement
  private summary: LineSummary[] | null = null
  private palette: Palette | null = null
  private frame = 0
  private repaintTimer: ReturnType<typeof setTimeout> | null = null
  private paintDue = true
  private lastPaint = 0
  private regionTop = 0
  private grab: number | null = null
  private pendingY: number | null = null
  private readonly resize: ResizeObserver
  private readonly theme: MutationObserver
  private readonly scheme: MediaQueryList
  private readonly win: Window & typeof globalThis

  private readonly view: EditorView
  private readonly host: MinimapHost

  constructor(view: EditorView, host: MinimapHost) {
    this.view = view
    this.host = host
    const doc = view.dom.ownerDocument
    this.win = (doc.defaultView ?? window) as Window & typeof globalThis
    this.el = doc.createElement('div')
    this.el.className = 'md-minimap'
    this.el.setAttribute('aria-hidden', 'true')
    this.canvas = doc.createElement('canvas')
    this.region = doc.createElement('div')
    this.region.className = 'md-minimap-view'
    this.probe = doc.createElement('span')
    this.probe.className = 'md-minimap-probe'
    this.el.append(this.canvas, this.region, this.probe)
    ;(view.dom.parentElement ?? view.dom).append(this.el)

    this.el.addEventListener('pointerdown', this.onDown)
    view.scrollDOM.addEventListener('scroll', this.onScroll, { passive: true })
    this.resize = new this.win.ResizeObserver(() => this.invalidate(true))
    this.resize.observe(this.el)
    // The scroller's content box shrinks when its vertical scrollbar appears or the bar changes width: `draw` re-reads it then.
    this.resize.observe(view.scrollDOM)
    this.theme = new this.win.MutationObserver(() => { this.palette = null; this.invalidate(true) })
    this.theme.observe(doc.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] })
    this.scheme = this.win.matchMedia('(prefers-color-scheme: dark)')
    this.scheme.addEventListener('change', this.onScheme)
    this.invalidate(true)
  }

  update(u: ViewUpdate): void {
    if (u.docChanged) { this.summary = null; this.invalidate(true) }
    else if (u.geometryChanged || u.viewportChanged) this.invalidate(false)
  }

  destroy(): void {
    if (this.frame) this.win.cancelAnimationFrame(this.frame)
    if (this.repaintTimer) clearTimeout(this.repaintTimer)
    this.resize.disconnect()
    this.theme.disconnect()
    this.scheme.removeEventListener('change', this.onScheme)
    this.view.scrollDOM.removeEventListener('scroll', this.onScroll)
    this.stopDrag()
    this.el.remove()
  }

  private onScheme = () => { this.palette = null; this.invalidate(true) }
  private onScroll = () => this.invalidate(false)

  /** Schedules a frame; `paint` also repaints the canvas (throttled to REPAINT_MS while the text keeps changing). */
  private invalidate(paint: boolean): void {
    if (paint) {
      const wait = REPAINT_MS - (Date.now() - this.lastPaint)
      // A text change soon after a paint waits for the timer; the region still follows in the next frame.
      if (wait > 0 && this.summary === null && this.lastPaint > 0) {
        this.repaintTimer ??= setTimeout(() => { this.repaintTimer = null; this.paintDue = true; this.schedule() }, wait)
      } else this.paintDue = true
    }
    this.schedule()
  }

  private schedule(): void {
    if (!this.frame) this.frame = this.win.requestAnimationFrame(() => { this.frame = 0; this.draw() })
  }

  private lines(): number { return this.view.state.doc.lines }

  private draw(): void {
    // The column sits left of the editor's vertical scrollbar (as Monaco's does): its right edge is the scrollbar's width in.
    const sb = this.view.scrollDOM.offsetWidth - this.view.scrollDOM.clientWidth
    this.el.style.right = `${Math.max(0, sb)}px`
    const height = this.el.clientHeight, width = this.el.clientWidth
    if (!height || !width) return
    const lh = lineHeightFor(this.lines(), height)
    if (this.paintDue) {
      this.paintDue = false
      this.lastPaint = Date.now()
      this.paint(width, height, lh)
    }
    const docTop = this.view.scrollDOM.getBoundingClientRect().top - this.view.documentTop
    const top = fractionalLineAt(this.view, docTop)
    const bottom = fractionalLineAt(this.view, docTop + this.view.scrollDOM.clientHeight)
    const r = viewRect(top, Math.max(top, bottom), lh, height)
    this.regionTop = r.y
    this.region.style.transform = `translateY(${r.y}px)`
    this.region.style.height = `${r.height}px`
  }

  private colours(): Palette {
    if (this.palette) return this.palette
    const style = this.win.getComputedStyle(this.probe)
    const out = {} as Palette
    for (const [kind, token] of Object.entries(TOKEN_OF) as [LineKind, string][]) {
      this.probe.style.color = `var(${token})`
      out[kind] = style.color
    }
    return (this.palette = out)
  }

  private paint(width: number, height: number, lh: number): void {
    const dpr = this.win.devicePixelRatio || 1
    const w = Math.round(width * dpr), h = Math.round(height * dpr)
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h }
    const ctx = this.canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, width, height)
    const summary = this.summary ??= classifyLines(this.view.state.doc.iterLines())
    const colours = this.colours()
    const pad = 4
    const col = (width - pad * 2) / MAP_COLUMNS
    const bar = Math.max(lh * 0.7, Math.min(lh, 1))
    // Two passes: the body first, the headings over it, so a long document still shows its headings.
    for (const pass of [false, true]) {
      ctx.globalAlpha = pass ? 1 : 0.55
      for (let i = 0; i < summary.length; i++) {
        const s = summary[i]!
        if (s.kind === 'blank' || HEADINGS.has(s.kind) !== pass) continue
        const indent = Math.min(MAP_COLUMNS, s.indent)
        const len = s.kind === 'rule' ? MAP_COLUMNS - indent : Math.min(MAP_COLUMNS - indent, Math.max(1, s.length))
        ctx.fillStyle = colours[s.kind]
        ctx.fillRect(pad + indent * col, i * lh, len * col, pass ? Math.max(bar, 2) : bar)
      }
    }
    ctx.globalAlpha = 1
  }

  // ---------- pointer: press and drag scroll the editor ----------

  private onDown = (e: PointerEvent) => {
    if (e.button !== 0) return
    e.preventDefault()
    const y = this.localY(e)
    const top = this.regionTop
    const height = this.region.offsetHeight
    this.grab = y >= top && y <= top + height ? y - top : height / 2
    this.el.setPointerCapture?.(e.pointerId)
    this.el.addEventListener('pointermove', this.onMove)
    this.el.addEventListener('pointerup', this.onUp)
    this.el.addEventListener('pointercancel', this.onUp)
    this.el.classList.add('md-minimap-drag')
    this.scrollFor(y)
  }

  private onMove = (e: PointerEvent) => {
    if (this.grab === null) return
    const first = this.pendingY === null
    this.pendingY = this.localY(e)
    if (first) this.win.requestAnimationFrame(() => {
      const y = this.pendingY
      this.pendingY = null
      if (y !== null && this.grab !== null) this.scrollFor(y)
    })
  }

  private onUp = (e: PointerEvent) => {
    this.el.releasePointerCapture?.(e.pointerId)
    this.stopDrag()
  }

  private stopDrag(): void {
    this.grab = null
    this.pendingY = null
    this.el.removeEventListener('pointermove', this.onMove)
    this.el.removeEventListener('pointerup', this.onUp)
    this.el.removeEventListener('pointercancel', this.onUp)
    this.el.classList.remove('md-minimap-drag')
  }

  private scrollFor(y: number): void {
    const lh = lineHeightFor(this.lines(), this.el.clientHeight)
    this.host.scrollToLine(topLineForPointer(y, this.grab ?? 0, lh, this.lines()))
  }

  private localY(e: PointerEvent): number { return e.clientY - this.el.getBoundingClientRect().top }
}
