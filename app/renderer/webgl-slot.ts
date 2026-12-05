// The WebGL lifecycle of one xterm, free of runtime imports so it unit-tests without a GPU or a DOM.
// Chromium keeps ~16 WebGL contexts per document, so only the terminal in view holds one: out of view the
// addon is released and the DOM renderer draws; back in view it loads again. A context the browser takes away
// marks the slot lost for good (DOM from then on); releasing one ourselves never does.
//
// Out of view the terminal's rendering is also held (RenderGate). Releasing WebGL makes xterm put a fresh DOM
// renderer in and lay out every visible row at once (`handleResize` → `renderRows`), measuring each new string
// with an `offsetWidth` read: on a big document each read is a forced layout, seconds of main thread for a
// terminal nobody sees. xterm has a paused state for exactly this, but it is driven by its own
// IntersectionObserver, which ignores `visibility:hidden` (another desk, the closed drawer, a hidden pad): there
// the terminal still "intersects" and never pauses. The gate puts xterm in that paused state from our own
// visibility report, so the row work waits until the terminal is seen again, where WebGL loads anyway.
import type { Terminal } from '@xterm/xterm'

/** What the slot needs of a WebGL renderer: a way to release it. */
export interface WebglHandle { dispose(): void }
/** Loads a WebGL renderer on an opened xterm; `onLost` runs when the browser takes the context away. */
export type WebglLoader = (term: Terminal, onLost: () => void) => WebglHandle | undefined

/**
 * Holds a terminal's rendering while it is out of view; `release` paints what is owed. Both are idempotent. `paint`, when
 * there, draws every row in this task (not in the next animation frame); without it the terminal refreshes as usual.
 */
export interface RenderGate { hold(): void; release(): void; paint?(): void }

/**
 * The members of xterm's RenderService (6.0.0) the gate drives. Private ones too, kept by xterm's build (the WebGL
 * addon reaches the same object the same way). When one is missing the gate does nothing (xterm as it is).
 */
export interface RenderServiceInternals {
  _isPaused: boolean
  _needsFullRefresh: boolean
  /** xterm's own pause/resume: paused, refreshes only mark a full refresh owed; resumed, the owed one is done. */
  _handleIntersectionChange(entry: { isIntersecting: boolean }): void
  /** Paused, xterm still runs the renderer's resize at idle time; a fresh DOM renderer renders every row there. */
  handleResize(cols: number, rows: number): void
  /** The debounced frame callback: one already queued when the gate closes would draw on the DOM renderer. */
  _renderRows(start: number, end: number): void
  /** Called on the renderer even while paused; the DOM renderer renders every row for it. */
  handleSelectionChanged(start: [number, number] | undefined, end: [number, number] | undefined, columnSelectMode: boolean): void
  /** Called on the renderer even while paused; the DOM renderer renders rows for them. */
  handleFocus(): void
  handleBlur(): void
}

/** The paths by which row work reaches the renderer of a paused render service. */
const SHADOWED = ['handleResize', '_renderRows', 'handleSelectionChanged', 'handleFocus', 'handleBlur'] as const
type Shadowed = typeof SHADOWED[number]
type AnyMethod = (...args: unknown[]) => void

function renderServiceOf(term: Terminal): RenderServiceInternals | undefined {
  const rs = (term as unknown as { _core?: { _renderService?: Partial<RenderServiceInternals> } })._core?._renderService
  if (!rs) return undefined
  const proto = Object.getPrototypeOf(rs) as Record<string, unknown> | null
  const ok = typeof rs._isPaused === 'boolean' && typeof rs._handleIntersectionChange === 'function'
    && SHADOWED.every(name => typeof proto?.[name] === 'function')
  return ok ? rs as RenderServiceInternals : undefined
}

/**
 * The gate over an opened xterm. `hold` pauses the render service (xterm's own paused state: refreshes become one
 * owed full refresh) and shadows, with own properties over the prototype's methods, the calls that reach the renderer
 * even while paused: a resize (xterm would still run it at idle), a frame already queued, a selection change, focus and
 * blur. Held, each is kept as owed (the latest of its kind) instead of drawn. `release` removes the shadows, replays
 * what is owed on the renderer in place then (WebGL when it loaded again) and resumes, which paints every row once.
 * While held, xterm's own observer may resume it (a layout change makes the terminal intersect again): the shadows
 * then call through, so nothing is ever drawn with stale state.
 */
export function xtermRenderGate(term: Terminal): RenderGate {
  let held: RenderServiceInternals | undefined
  let owed = new Map<Shadowed | 'focus', unknown[]>()
  return {
    hold(): void {
      if (held) return
      const rs = renderServiceOf(term)
      if (!rs) return
      held = rs
      owed = new Map()
      const proto = Object.getPrototypeOf(rs) as Record<Shadowed, AnyMethod>
      const own = rs as unknown as Record<Shadowed, AnyMethod>
      rs._handleIntersectionChange({ isIntersecting: false })
      for (const name of SHADOWED) {
        own[name] = (...args: unknown[]): void => {
          if (!rs._isPaused) { proto[name].apply(rs, args); return }
          rs._needsFullRefresh = true
          if (name === '_renderRows') return // the owed full refresh covers it
          owed.set(name === 'handleFocus' || name === 'handleBlur' ? 'focus' : name, name === 'handleBlur' || name === 'handleFocus' ? [name] : args)
        }
      }
    },
    release(): void {
      const rs = held
      if (!rs) return
      held = undefined
      const own = rs as unknown as Partial<Record<Shadowed, AnyMethod>>
      for (const name of SHADOWED) delete own[name]
      if (owed.has('handleResize')) rs.handleResize(term.cols, term.rows) // paused still: queued, run by the resume below
      const sel = owed.get('handleSelectionChanged') as Parameters<RenderServiceInternals['handleSelectionChanged']> | undefined
      if (sel) rs.handleSelectionChanged(...sel)
      const focus = owed.get('focus')?.[0]
      if (focus === 'handleFocus') rs.handleFocus()
      else if (focus === 'handleBlur') rs.handleBlur()
      owed = new Map()
      rs._handleIntersectionChange({ isIntersecting: true })
    },
    // xterm draws in an animation frame callback; one asked for in the task that shows the terminal can miss the first
    // frame that shows it (that frame then paints the new WebGL canvas empty). Drawn here, that frame has the rows. The
    // frame xterm queued still runs (one more full draw). Held, paused or without the members: xterm's own refresh.
    paint(): void {
      const rs = held ? undefined : renderServiceOf(term)
      if (!rs || rs._isPaused) { term.refresh(0, term.rows - 1); return }
      rs._renderRows(0, term.rows - 1)
    },
  }
}

export class WebglSlot {
  private handle: WebglHandle | undefined
  private lost = false
  private hidden = false
  private started = false
  private readonly term: Terminal
  private readonly loader: WebglLoader
  private readonly gate: RenderGate

  constructor(term: Terminal, loader: WebglLoader, gate: RenderGate = xtermRenderGate(term)) {
    this.term = term
    this.loader = loader
    this.gate = gate
  }

  get active(): boolean { return this.handle !== undefined }

  /** After `term.open()`: loads WebGL unless the terminal is out of view or the context was lost. */
  start(): void {
    this.started = true
    if (this.hidden) this.gate.hold()
    this.load()
  }

  /** Releases the addon (if any); true when there was one. */
  drop(): boolean {
    const handle = this.handle
    this.handle = undefined // first: a late loss event of this addon is then ignored (see load)
    handle?.dispose()
    return handle !== undefined
  }

  /** The xterm is about to be disposed: the addon goes without xterm drawing the DOM rows it would fall back to. */
  dispose(): void {
    this.gate.hold()
    this.drop()
  }

  /** Loads WebGL again after a `drop()` the caller did for its own reasons; no-op when hidden or lost. */
  load(): void {
    if (!this.started || this.lost || this.hidden || this.handle) return
    const handle: WebglHandle | undefined = this.loader(this.term, () => {
      // Only a loss of the current addon counts: one we released is no longer `this.handle`.
      if (this.handle !== handle) return
      this.handle = undefined
      this.lost = true
    })
    this.handle = handle
  }

  /**
   * Out of view: rendering held first, then WebGL released (the DOM renderer xterm puts in draws nothing yet).
   * Back in view: WebGL loaded while still held, then released, so the rows are drawn by the renderer in view, at once
   * (the gate's `paint`): the first frame that shows the terminal has them.
   */
  setVisible(visible: boolean): void {
    if (this.hidden === !visible) return
    this.hidden = !visible
    if (this.hidden) {
      this.gate.hold()
      this.drop()
      return
    }
    this.load()
    this.gate.release()
    // The new renderer starts blank: paint every row now, so the frame that shows the terminal has them.
    if (!this.handle || !this.term.element) return
    if (this.gate.paint) this.gate.paint()
    else this.term.refresh(0, this.term.rows - 1)
  }
}
