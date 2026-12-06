// The WebGL lifecycle of one xterm, free of runtime imports so it unit-tests without a GPU or a DOM.
// Chromium keeps ~16 WebGL contexts per document, so only the terminal in view holds one: out of view the
// addon is released and the DOM renderer draws; back in view it loads again. A context the browser takes away
// marks the slot lost for good (DOM from then on); releasing one ourselves never does.
import type { Terminal } from '@xterm/xterm'

/** What the slot needs of a WebGL renderer: a way to release it. */
export interface WebglHandle { dispose(): void }
/** Loads a WebGL renderer on an opened xterm; `onLost` runs when the browser takes the context away. */
export type WebglLoader = (term: Terminal, onLost: () => void) => WebglHandle | undefined

export class WebglSlot {
  private handle: WebglHandle | undefined
  private lost = false
  private hidden = false
  private started = false
  private readonly term: Terminal
  private readonly loader: WebglLoader

  constructor(term: Terminal, loader: WebglLoader) {
    this.term = term
    this.loader = loader
  }

  get active(): boolean { return this.handle !== undefined }

  /** After `term.open()`: loads WebGL unless the terminal is out of view or the context was lost. */
  start(): void {
    this.started = true
    this.load()
  }

  /** Releases the addon (if any); true when there was one. */
  drop(): boolean {
    const handle = this.handle
    this.handle = undefined // first: a late loss event of this addon is then ignored (see load)
    handle?.dispose()
    return handle !== undefined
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

  setVisible(visible: boolean): void {
    if (this.hidden === !visible) return
    this.hidden = !visible
    if (this.hidden) { this.drop(); return }
    this.load()
    // The new renderer starts blank: paint every row.
    if (this.handle && this.term.element) this.term.refresh(0, this.term.rows - 1)
  }
}
