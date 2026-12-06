// Dragging a pin of an action bar or of a menu's strip to reorder it and to change its side. The drag starts
// only past DRAG_THRESHOLD, so a click still runs the action; the click that ends a drag is swallowed. Where the pin lands
// is shared/actions/pin-edit.ts pinDropAt; while dragging, the landing place is marked with `data-drop` (styles.css).
import { DRAG_THRESHOLD, pinDropAt, type PinDrop, type PinSide, type PinSpot } from '../shared/actions/index.ts'

export interface PinDragOptions {
  /** Holds the pins: buttons `.pin` with `data-id` and `data-side`. */
  container: HTMLElement
  /** Whether the level lets the pins move now (`reorder`). */
  enabled(): boolean
  /** The elastic space between the sides (the bar's `.ab-sp`, the menu strip's `.ctx-pins-sp`); without it the side never changes. */
  gap?(): HTMLElement | undefined
  drop(id: string, beforeId: string | null, side?: PinSide): void
}

const PIN = 'button.pin[data-id]'

/** Starts following the pointer on the container's pins; returns the stop. */
export function attachPinDrag(o: PinDragOptions): () => void {
  let marked: HTMLElement[] = []
  const unmark = (): void => { for (const m of marked) delete m.dataset.drop; marked = [] }
  const mark = (el: HTMLElement | undefined, value: string): void => { if (el) { el.dataset.drop = value; marked.push(el) } }

  const spots = (): PinSpot[] => [...o.container.querySelectorAll<HTMLElement>(PIN)]
    .filter(b => !b.hidden && b.offsetParent !== null)
    .map(b => { const r = b.getBoundingClientRect(); return { id: b.dataset.id!, side: (b.dataset.side === 'left' ? 'left' : 'right') as PinSide, left: r.left, right: r.right } })

  const dropAt = (id: string, x: number): PinDrop | undefined => {
    const g = o.gap?.()
    const r = g?.isConnected ? g.getBoundingClientRect() : undefined
    return pinDropAt(spots(), id, x, r ? { left: r.left, right: r.right } : undefined)
  }

  const onDown = (ev: PointerEvent): void => {
    if (ev.button !== 0 || !o.enabled()) return
    const b = (ev.target as Element | null)?.closest<HTMLButtonElement>(PIN)
    if (!b || !o.container.contains(b)) return
    const id = b.dataset.id!
    const x0 = ev.clientX, y0 = ev.clientY
    let dragging = false
    let last: PinDrop | undefined
    const move = (e: PointerEvent): void => {
      if (!dragging) {
        if (Math.hypot(e.clientX - x0, e.clientY - y0) < DRAG_THRESHOLD) return
        dragging = true
        b.classList.add('pin-dragging')
      }
      unmark()
      last = dropAt(id, e.clientX)
      if (!last) return
      const m = last.mark
      if ('gap' in m) mark(o.gap?.(), m.gap)
      else mark(o.container.querySelector<HTMLElement>(`${PIN}[data-id="${CSS.escape(m.id)}"]`) ?? undefined, m.edge)
    }
    const end = (e: PointerEvent): void => {
      removeEventListener('pointermove', move, true)
      removeEventListener('pointerup', end, true)
      removeEventListener('pointercancel', end, true)
      b.classList.remove('pin-dragging')
      unmark()
      if (!dragging) return
      // The click that follows the release is the drag's, not a pick.
      const swallow = (c: MouseEvent): void => { c.stopPropagation(); c.preventDefault() }
      addEventListener('click', swallow, { capture: true, once: true })
      setTimeout(() => removeEventListener('click', swallow, true), 0)
      if (e.type === 'pointerup') {
        const d = dropAt(id, e.clientX) ?? last
        if (d) o.drop(id, d.beforeId, d.side)
      }
    }
    addEventListener('pointermove', move, true)
    addEventListener('pointerup', end, true)
    addEventListener('pointercancel', end, true)
  }
  o.container.addEventListener('pointerdown', onDown)
  return () => { o.container.removeEventListener('pointerdown', onDown); unmark() }
}
