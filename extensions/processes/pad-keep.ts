// What the "Processos" pad keeps across a redraw: the scroll of each view and, when the keyboard was inside the pad, the
// focus. The pad rebuilds its whole tree on every draw, so both live in memory and are given back to the new tree.
// Pure logic over minimal shapes (no DOM library): the renderer passes real elements, the unit tests plain objects.

export type PadViewId = 'procs' | 'ports'

/** The part of an element that scrolls. */
export interface ScrollBox { scrollTop: number; clientHeight: number }

/**
 * Remembers one scroll position per view.
 * A box with no height is not measurable (detached, `display: none`): the browser reports 0 for it whatever the person
 * left there, so such a read never overwrites what was saved. A restore never writes the memory either: if the browser
 * clamps the position because the list got shorter, the next save reads the clamped value, the nearest one possible.
 */
export class ScrollKeep {
  private readonly top: Record<PadViewId, number> = { procs: 0, ports: 0 }

  /** Call before the tree is replaced, and before the view changes. */
  save(view: PadViewId, box: ScrollBox | null | undefined): void {
    if (!box || box.clientHeight <= 0) return
    this.top[view] = box.scrollTop
  }

  /** Call on the new tree. */
  restore(view: PadViewId, box: { scrollTop: number } | null | undefined): void {
    if (box) box.scrollTop = this.top[view]
  }

  saved(view: PadViewId): number { return this.top[view] }
}

/** A control the keyboard can sit on. */
export interface Focusable { disabled?: boolean; focus(opts: { preventScroll: true }): void }

/** What the renderer read from the focused element. `ctl` is its `data-action` or `data-keep`. */
export interface FocusHit {
  /** The process' row it sits in. */
  row?: string
  /** The port's row it sits in. */
  port?: string
  ctl?: string
  /** A view's button (`data-view`). */
  view?: PadViewId
}

export type FocusKey =
  | { scope: 'row'; id: string; ctl?: string }
  | { scope: 'port'; id: string; ctl?: string }
  | { scope: 'head'; ctl?: string }
  | { scope: 'bar'; ctl?: string }
  | { scope: 'other' }

/**
 * The focus to give back, or nothing. Only a keyboard that was inside THIS pad (there may be more than one) is kept:
 * a redraw never takes the focus from anywhere else.
 */
export function captureFocus(inside: boolean, hit: FocusHit | undefined): FocusKey | undefined {
  if (!inside) return undefined
  if (hit?.row !== undefined) return { scope: 'row', id: hit.row, ...(hit.ctl !== undefined ? { ctl: hit.ctl } : {}) }
  if (hit?.port !== undefined) return { scope: 'port', id: hit.port, ...(hit.ctl !== undefined ? { ctl: hit.ctl } : {}) }
  if (hit?.view !== undefined) return { scope: 'head', ctl: hit.view }
  if (hit?.ctl?.startsWith('sort-')) return { scope: 'head', ctl: hit.ctl }   // the sort buttons of the board's header
  if (hit?.ctl === 'refresh') return { scope: 'bar', ctl: 'refresh' }
  return { scope: 'other' }
}

/** The new tree, as the renderer can answer for it. */
export interface PadTree {
  /** The controls of one row (`row`: a process, `port`: a port), by `ctl`, in document order. */
  controls(scope: 'row' | 'port', id: string): { ctl: string; el: Focusable }[]
  /** The pad's fixed controls: the views' buttons (`ctl` is the view) and, in the ports view, "Atualizar" (`refresh`). */
  fixed(scope: 'head' | 'bar'): { ctl: string; el: Focusable }[]
}

const usable = (f: Focusable | undefined): f is Focusable => !!f && !f.disabled

/**
 * Gives the focus back, without scrolling, in this order: (a) the same control in the same row; (b) the row's "⋯", or
 * else its first enabled button (the control is disabled while an act runs, the row changed group, the forget
 * confirmation replaced the buttons); (c) the current view's button, which sits outside the scrolling area.
 * Returns where it landed.
 */
export function restoreFocus(key: FocusKey | undefined, tree: PadTree, view: PadViewId): 'same' | 'row' | 'view' | undefined {
  if (!key) return undefined
  const go = (f: Focusable): void => f.focus({ preventScroll: true })
  if (key.scope === 'row' || key.scope === 'port') {
    const own = tree.controls(key.scope, key.id)
    const same = key.ctl !== undefined ? own.find(c => c.ctl === key.ctl)?.el : undefined
    if (usable(same)) { go(same); return 'same' }
    if (key.scope === 'row') {
      const near = own.find(c => c.ctl === 'more' && usable(c.el))?.el ?? own.find(c => usable(c.el))?.el
      if (near) { go(near); return 'row' }
    }
  } else if (key.scope === 'head' || key.scope === 'bar') {
    const same = tree.fixed(key.scope).find(c => c.ctl === key.ctl)?.el
    if (usable(same)) { go(same); return 'same' }
  }
  const tab = tree.fixed('head').find(c => c.ctl === view)?.el
  if (usable(tab)) { go(tab); return 'view' }
  return undefined
}
