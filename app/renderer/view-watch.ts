// The shared scheduler of the terminals' view trackers (VisibilityReporter in panel.ts). Each tracker reads
// `checkVisibility`, and its report writes to the DOM (an xterm mounted, WebGL started); one observer per tracker made a
// layer flip read, write, read, write… across every terminal of the layer, one forced style recalculation each. Here a
// layer flip or an IntersectionObserver delivery only marks trackers dirty; one microtask (same task: a pane coming into
// view is told before the next frame, as before) reads every dirty tracker first and then applies the results.
// One IntersectionObserver serves every tracker (so one delivery is one batch) and one MutationObserver serves each layer.

/** What the scheduler needs of a tracker: a read with no DOM writes, and the apply of what was read. */
export interface ViewTracker {
  /** Sets the tracker's intersection from its latest IntersectionObserver entry (no DOM writes). */
  intersect(entry: IntersectionObserverEntry): void
  /** Reads whether the element is on screen now (no DOM writes). */
  read(): boolean
  /** Acts on a read (may write to the DOM). */
  apply(visible: boolean): void
}

type Layer = { mo: MutationObserver; trackers: Set<ViewTracker> }

const dirty = new Set<ViewTracker>()
const layers = new Map<Element, Layer>()
const byElement = new Map<Element, ViewTracker>()
let io: IntersectionObserver | undefined
let queued = false

function flush(): void {
  queued = false
  if (dirty.size === 0) return
  const batch = [...dirty]
  dirty.clear()
  const seen = batch.map(t => t.read())
  for (let i = 0; i < batch.length; i++) batch[i]!.apply(seen[i]!)
}

/** Marks a tracker to be read in the next flush (one microtask for every mark of the current task step). */
export function markDirty(t: ViewTracker): void {
  dirty.add(t)
  if (queued) return
  queued = true
  queueMicrotask(flush)
}

/** Starts watching `el`'s intersection with the viewport for `t`; false when the environment has no IntersectionObserver. */
export function watchIntersection(el: Element, t: ViewTracker): boolean {
  if (typeof IntersectionObserver === 'undefined') return false
  io ??= new IntersectionObserver(entries => {
    const last = new Map<Element, IntersectionObserverEntry>()
    for (const e of entries) last.set(e.target, e)
    for (const [target, e] of last) {
      const owner = byElement.get(target)
      if (!owner) continue
      owner.intersect(e)
      markDirty(owner)
    }
  })
  byElement.set(el, t)
  io.observe(el)
  return true
}

export function unwatchIntersection(el: Element, t: ViewTracker): void {
  if (byElement.get(el) !== t) return
  byElement.delete(el)
  io?.unobserve(el)
}

/** Adds `t` to the trackers told when `layer`'s class or data-open flips (one MutationObserver per layer). */
export function joinLayer(layer: Element, t: ViewTracker): void {
  let l = layers.get(layer)
  if (!l) {
    const trackers = new Set<ViewTracker>()
    const mo = new MutationObserver(() => { for (const x of trackers) markDirty(x) })
    mo.observe(layer, { attributes: true, attributeFilter: ['class', 'data-open'] })
    l = { mo, trackers }
    layers.set(layer, l)
  }
  l.trackers.add(t)
}

export function leaveLayer(layer: Element, t: ViewTracker): void {
  const l = layers.get(layer)
  if (!l) return
  l.trackers.delete(t)
  if (l.trackers.size > 0) return
  l.mo.disconnect()
  layers.delete(layer)
}

/** A disposed tracker is not read again. */
export function forget(t: ViewTracker): void {
  dirty.delete(t)
}
