// Whether the pane is on screen, told only when it changes. An inactive tab is display:none (the observer sees it leave); another
// desk, the closed drawer and a hidden pad are `visibility:hidden`, which the IntersectionObserver ignores, so a MutationObserver
// on the nearest layer reads the visibility again when its class or `data-open` flips (the same layers the terminal's reporter
// watches, app/renderer/panel.ts). Nothing runs at rest: both observers wake only on a change, and the read happens in their
// callbacks, never after a write of ours. Not delayed: a pane that moves between groups is off screen for a moment, and then it only
// costs an `unwatch` and a `watch`.
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'

const LAYERS = '.desk-layer, .drawer, .pad'

export class ViewWatcher implements IDisposable {
  private readonly el: Element
  private readonly send: (visible: boolean) => void
  private readonly io: IntersectionObserver
  private readonly mo: MutationObserver
  private intersecting = false
  private watched: Element | null = null
  private told = false

  constructor(el: Element, send: (visible: boolean) => void) {
    this.el = el
    this.send = send
    this.io = new IntersectionObserver((entries) => {
      const e = entries[entries.length - 1]
      if (!e) return
      this.intersecting = e.isIntersecting && e.boundingClientRect.width > 0 && e.boundingClientRect.height > 0
      this.rewatch()
      this.recompute()
    })
    this.io.observe(el)
    this.mo = new MutationObserver(() => { this.recompute() })
  }

  /** The layer that hides this pane as a whole is the one whose class flips are watched. */
  private rewatch(): void {
    const layer = this.el.closest(LAYERS)
    if (layer === this.watched) return
    this.mo.disconnect()
    this.watched = layer
    if (layer) this.mo.observe(layer, { attributes: true, attributeFilter: ['class', 'data-open'] })
  }

  private recompute(): void {
    const shown = (this.el as Element & { checkVisibility?: (o: { visibilityProperty: boolean }) => boolean }).checkVisibility?.({ visibilityProperty: true }) ?? true
    const now = this.intersecting && shown
    if (now === this.told) return
    this.told = now
    this.send(now)
  }

  dispose(): void {
    this.io.disconnect()
    this.mo.disconnect()
  }
}
