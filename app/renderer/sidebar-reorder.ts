// Dragging an icon of a side bar's strip to a new place in the same strip (pointer events, no native drag).
//
// A press only becomes a drag after DRAG_THRESHOLD px of movement; below that the button's own click runs as always. The
// strip's icons are measured once, when the drag starts (nothing was written before that); every move after only writes:
// the dragged icon follows the pointer, the others shift to open the gap (`transform`, with a short transition from CSS)
// and a thin accent line marks where it will land. The pointer leaving the strip cancels the drop (the icons go back).
// The listeners live on the document only for the length of the gesture and are removed when it ends.
import { dropIndex } from './sidebar-rules.ts'

export const DRAG_THRESHOLD = 4

export interface StripDrag {
  /** True once the movement passed the threshold (the click that follows the release must be ignored). */
  active: boolean
  /** The strip was due a redraw while the drag lasted (see SideBars.render): the owner redraws when the drag ends. */
  stale: boolean
  cancel(): void
}

export interface StripDragOptions {
  strip: HTMLElement
  button: HTMLElement
  /** The strip's icons in order (the dragged one among them). */
  buttons(): HTMLElement[]
  /** The icon was dropped at `index` (its place among the others once taken out). Called only for a drop inside the strip. */
  drop(index: number): void
  /** The gesture is over (dropped, cancelled or released without moving). */
  end(drag: StripDrag): void
}

export function beginStripDrag(down: PointerEvent, o: StripDragOptions): StripDrag {
  const { strip, button } = o
  const startX = down.clientX, startY = down.clientY
  let rects: DOMRect[] = []
  let box: DOMRect | undefined
  let from = -1
  let items: HTMLElement[] = []
  let line: HTMLElement | undefined
  let target: number | undefined
  let shown = false
  const drag: StripDrag = { active: false, stale: false, cancel: () => finish(false) }

  const place = (t: number | undefined): void => {
    if (t === target && shown) return
    target = t
    shown = true
    // The icons other than the dragged one, in order: the one at position i keeps its slot unless the gap moves past it.
    let i = 0
    for (let k = 0; k < items.length; k++) {
      if (k === from) continue
      const desired = t === undefined ? k : i < t ? i : i + 1
      const dy = rects[desired]!.top - rects[k]!.top
      items[k]!.style.transform = dy ? `translateY(${dy}px)` : ''
      i++
    }
    if (line) {
      line.hidden = t === undefined
      if (t !== undefined) line.style.top = `${rects[t]!.top - box!.top}px`
    }
  }

  const start = (): void => {
    items = o.buttons()
    from = items.indexOf(button)
    if (from < 0) return finish(false)
    // Reads, all before the first write of the gesture.
    rects = items.map(b => b.getBoundingClientRect())
    box = strip.getBoundingClientRect()
    drag.active = true
    strip.classList.add('sb-reordering')
    button.classList.add('sb-dragging')
    line = document.createElement('div')
    line.className = 'sb-drop-line'
    line.hidden = true
    strip.append(line)
    try { button.setPointerCapture(down.pointerId) } catch { /* the pointer is gone: the release ends it */ }
  }

  const move = (ev: PointerEvent): void => {
    if (ev.pointerId !== down.pointerId) return
    if (!drag.active) {
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_THRESHOLD) return
      start()
      if (!drag.active) return
    }
    button.style.transform = `translateY(${ev.clientY - startY}px)`
    const b = box!
    const inside = ev.clientX >= b.left && ev.clientX <= b.right && ev.clientY >= b.top && ev.clientY <= b.bottom
    place(inside ? dropIndex(rects.filter((_, k) => k !== from).map(r => r.top + r.height / 2), ev.clientY) : undefined)
  }
  const up = (ev: PointerEvent): void => { if (ev.pointerId === down.pointerId) finish(true) }
  const cancel = (ev: PointerEvent): void => { if (ev.pointerId === down.pointerId) finish(false) }
  const key = (ev: KeyboardEvent): void => {
    if (ev.key !== 'Escape' || !drag.active) return
    ev.preventDefault()
    ev.stopPropagation()
    finish(false)
  }

  let done = false
  function finish(released: boolean): void {
    if (done) return
    done = true
    document.removeEventListener('pointermove', move, true)
    document.removeEventListener('pointerup', up, true)
    document.removeEventListener('pointercancel', cancel, true)
    document.removeEventListener('keydown', key, true)
    const landed = drag.active && released ? target : undefined
    if (drag.active) {
      try { button.releasePointerCapture(down.pointerId) } catch { /* already released */ }
      for (const b of items) b.style.transform = ''
      button.classList.remove('sb-dragging')
      strip.classList.remove('sb-reordering')
      line?.remove()
    }
    if (landed !== undefined) o.drop(landed)
    o.end(drag)
  }

  document.addEventListener('pointermove', move, true)
  document.addEventListener('pointerup', up, true)
  document.addEventListener('pointercancel', cancel, true)
  document.addEventListener('keydown', key, true)
  return drag
}
