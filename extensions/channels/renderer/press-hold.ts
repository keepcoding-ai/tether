// A press that started on a piece of the pane and has not ended: pointer down to up, Space down to up. A control replaced in between
// loses its click (the browser fires it on what both ends share), so what would redraw it asks `held` first and waits for `released`,
// called right after the press ends and its click ran. The search's results and the file tree hold their redraws the same way.

/** The last resort, for an end that never came. */
const PRESS_MAX_MS = 10_000
const ENDS = ['pointerup', 'pointercancel', 'dragend', 'keyup', 'blur'] as const

export class PressHold {
  private readonly root: HTMLElement
  private readonly pieces: string
  private readonly released: () => void
  private timer: ReturnType<typeof setTimeout> | undefined
  private by: 'pointer' | 'key' | undefined
  private disposed = false

  /** `pieces`: the selector of what a press holds, inside `root`. */
  constructor(root: HTMLElement, pieces: string, released: () => void) {
    this.root = root
    this.pieces = pieces
    this.released = released
    root.addEventListener('pointerdown', this.onPointer, true)
    root.addEventListener('keydown', this.onKey, true)
    for (const type of ENDS) window.addEventListener(type, this.onEnd, true)
  }

  get held(): boolean { return this.by !== undefined }

  dispose(): void {
    this.disposed = true
    clearTimeout(this.timer)
    this.root.removeEventListener('pointerdown', this.onPointer, true)
    this.root.removeEventListener('keydown', this.onKey, true)
    for (const type of ENDS) window.removeEventListener(type, this.onEnd, true)
  }

  private readonly onPointer = (ev: PointerEvent): void => { if (ev.button === 0) this.press('pointer', ev.target) }
  /** Space clicks as it goes up; Enter clicks at once and needs no hold. */
  private readonly onKey = (ev: KeyboardEvent): void => { if (ev.key === ' ') this.press('key', ev.target) }

  private press(by: 'pointer' | 'key', target: EventTarget | null): void {
    if (!(target instanceof Element) || !target.closest(this.pieces)) return
    this.by = by
    clearTimeout(this.timer)
    this.timer = setTimeout(this.end, PRESS_MAX_MS)
  }

  private readonly onEnd = (ev: Event): void => {
    if (ev.type === 'blur' ? ev.target !== window : ev.type === 'keyup' ? this.by !== 'key' || (ev as KeyboardEvent).key !== ' ' : this.by !== 'pointer') return
    this.end()
  }

  /** The click comes in the same task as the end: what waited runs in the next one. */
  private readonly end = (): void => {
    if (!this.by) return
    this.by = undefined
    clearTimeout(this.timer)
    setTimeout(() => { if (!this.disposed && !this.by) this.released() }, 0)
  }
}
