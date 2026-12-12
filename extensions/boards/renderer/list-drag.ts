// Dragging a row of the list by its grip. At rest the list has ONE listener (the grip's pointerdown, on the list's own element); the
// document listeners, the frame loop and the drop line exist only while a drag is on, and `cancel` (the view's dispose) lets them all
// go. The line says where the row lands; in a group the drop is refused outside that group (a drop must not change who directs by
// accident); near the top or the bottom the list scrolls. The drop is only said to the host: what to write is the pane's.
import type { Place } from '../order-rules.ts'
import { el } from './dom.ts'

export interface DragHost {
  list: HTMLElement
  body: HTMLElement
  /** A list sorted by a column has no grip: the order shown is not the board's. */
  sorted(): boolean
  /** `gk` is the group's key, undefined in the plain list. */
  drop(id: string, gk: string | undefined, to: Place): void
}

const MOVE_MIN = 4
const EDGE = 36

interface Drag { id: string; gk: string | undefined; row: HTMLElement; sec: HTMLElement; x0: number; y0: number; y: number; on: boolean; to: Place | undefined; frame: number }

export class ListDrag {
  private readonly line = el('div', 'bd-dl')
  private cur: Drag | undefined
  private offs: (() => void)[] = []

  private readonly h: DragHost

  constructor(h: DragHost) {
    this.h = h
    h.list.addEventListener('pointerdown', this.down)
  }

  get dragging(): boolean { return this.cur?.on === true }

  dispose(): void {
    this.h.list.removeEventListener('pointerdown', this.down)
    this.end()
  }

  private readonly down = (e: PointerEvent): void => {
    if (e.button !== 0 || this.cur || this.h.sorted()) return
    const t = e.target as HTMLElement | null
    const grip = t?.closest?.('.bd-gr')
    const row = grip?.closest<HTMLElement>('.bd-lr')
    const sec = row?.closest<HTMLElement>('.bd-gg')
    if (!grip || !row || !sec || !row.dataset.key) return
    e.preventDefault()
    this.cur = { id: row.dataset.key, gk: sec.dataset.gk, row, sec, x0: e.clientX, y0: e.clientY, y: e.clientY, on: false, to: undefined, frame: 0 }
    const move = (ev: PointerEvent): void => { this.move(ev) }
    const up = (): void => { this.up() }
    const stop = (): void => { this.end() }
    const key = (ev: KeyboardEvent): void => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopImmediatePropagation(); this.end() } }
    document.addEventListener('pointermove', move)
    document.addEventListener('pointerup', up)
    document.addEventListener('pointercancel', stop)
    document.addEventListener('keydown', key, true)
    window.addEventListener('blur', stop)
    this.offs = [
      () => { document.removeEventListener('pointermove', move) }, () => { document.removeEventListener('pointerup', up) },
      () => { document.removeEventListener('pointercancel', stop) }, () => { document.removeEventListener('keydown', key, true) },
      () => { window.removeEventListener('blur', stop) },
    ]
  }

  private move(e: PointerEvent): void {
    const d = this.cur
    if (!d) return
    if (!(e.buttons & 1)) { this.end(); return }
    d.y = e.clientY
    if (!d.on) {
      if (Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < MOVE_MIN) return
      d.on = true
      this.h.list.classList.add('bd-dragging')
      d.row.classList.add('held')
      this.h.body.append(this.line)
      d.frame = requestAnimationFrame(this.loop)
    }
    this.update()
  }

  /** Where the row would land at the pointer: every read first, then the writes (the line and the refusal). */
  private update(): void {
    const d = this.cur
    if (!d?.on) return
    const body = this.h.body
    const B = body.getBoundingClientRect()
    const S = d.sec.getBoundingClientRect()
    const rows = [...d.sec.querySelectorAll<HTMLElement>(':scope > .bd-lrows > .bd-lr')]
    const rects = rows.map((r) => r.getBoundingClientRect())
    const y = Math.max(B.top + 1, Math.min(d.y, B.bottom - 1))
    let to: Place | undefined
    let at = -1
    const refused = d.gk !== undefined && (y < S.top || y > S.bottom)
    if (!refused) {
      let n = rects.findIndex((r) => y < r.top + r.height / 2)
      if (n < 0) n = rows.length
      const hi = rows.indexOf(d.row)
      if (n !== hi && n !== hi + 1 && rows.length > 0) {
        const a = rows[n - 1], b = rows[n]
        to = a ? { after: a.dataset.key ?? '' } : { before: b?.dataset.key ?? '' }
        at = (a ? rects[n - 1]!.bottom : rects[0]!.top) - B.top + body.scrollTop
      }
    }
    d.to = to
    this.h.list.classList.toggle('bd-nodrop', refused)
    if (to) { this.line.style.top = `${Math.max(1, at)}px`; if (this.line.hidden) this.line.hidden = false } else if (!this.line.hidden) this.line.hidden = true
  }

  /** The frame loop lives only while the drag is on: it scrolls the list near its edges. */
  private readonly loop = (): void => {
    const d = this.cur
    if (!d?.on) return
    const B = this.h.body.getBoundingClientRect()
    const up = B.top + EDGE - d.y, dn = d.y - (B.bottom - EDGE)
    const v = up > 0 ? -up : dn > 0 ? dn : 0
    if (v !== 0) {
      const was = this.h.body.scrollTop
      this.h.body.scrollTop += Math.sign(v) * Math.min(12, Math.max(2, Math.abs(v) / 4))
      if (this.h.body.scrollTop !== was) this.update()
    }
    d.frame = requestAnimationFrame(this.loop)
  }

  private up(): void {
    const d = this.cur
    const hit = d?.on && d.to ? { id: d.id, gk: d.gk, to: d.to } : undefined
    this.end()
    if (hit) this.h.drop(hit.id, hit.gk, hit.to)
  }

  private end(): void {
    const d = this.cur
    this.cur = undefined
    for (const off of this.offs) off()
    this.offs = []
    if (!d) return
    if (d.frame) cancelAnimationFrame(d.frame)
    this.line.remove()
    this.line.hidden = false
    d.row.classList.remove('held')
    this.h.list.classList.remove('bd-dragging', 'bd-nodrop')
  }
}
