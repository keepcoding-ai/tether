// The builder mode's pill ("Montar a mesa"): a mini-map of the visible desk's boards in proportion, in the desk's top
// right corner, with the count ("3 quadros · 1 recolhido") and "Concluir". A click on a block collapses or expands that
// board; a double click leaves the mode with that board in focus; "Concluir" leaves the mode. It never maximizes.
//
// It exists only while the mode is on: mounted when the mode starts, removed (listeners and all) when it ends, so it
// costs nothing outside the mode. While on, a change of the desk only schedules a redraw for the next frame
// (`schedule`): one read pass over the boards' rects, then the writes, once per frame however many changes came.
import { pillCount, pillDodge, pillMap, type BoardRect } from './board-rules.ts'

/** A board of the visible desk as the pill draws it. */
export interface PillBoard {
  readonly rect: BoardRect
  readonly collapsed: boolean
  readonly active: boolean
  readonly attention: boolean
  readonly title: string
}

export interface BuilderPillHost {
  /** Where the pill is mounted (positioned: the desks' container). */
  readonly parent: HTMLElement
  /** One read pass: the visible desk's rect and its boards (visible ones only) and the rects of the frames' top "+" the pill must not cover, or undefined when there is none. */
  read(): { desk: BoardRect; boards: PillBoard[]; blocked: BoardRect[] } | undefined
  /** Collapses or expands the i-th board of the last read. */
  toggle(i: number): void
  /** Leaves the mode with the i-th board of the last read in focus. */
  leaveInto(i: number): void
  /** Leaves the mode. */
  done(): void
}

/** The mini-map's box, in pixels. */
const BOX = { width: 72, height: 44 }
/** How long a click waits for the second of a double click before it collapses or expands. */
const DOUBLE_MS = 260

export class BuilderPill {
  readonly element: HTMLElement
  private readonly map: HTMLElement
  private readonly count: HTMLElement
  private frame = 0
  private clickTimer: ReturnType<typeof setTimeout> | undefined
  /** Counts for the e2e: redraws of the pill. */
  draws = 0
  /** How far the pill is pushed down from its natural place (px), to leave the frames' top "+" clickable. */
  private dodge = 0

  private readonly host: BuilderPillHost

  constructor(host: BuilderPillHost) {
    this.host = host
    const el = this.element = document.createElement('div')
    el.className = 'builder-pill'
    el.setAttribute('role', 'group')
    el.setAttribute('aria-label', 'Mapa da mesa')
    this.map = document.createElement('div')
    this.map.className = 'bp-map'
    this.map.style.width = `${BOX.width}px`
    this.map.style.height = `${BOX.height}px`
    const text = document.createElement('div')
    text.className = 'bp-text'
    const head = document.createElement('div')
    head.className = 'bp-head'
    head.textContent = 'Montar a mesa'
    this.count = document.createElement('div')
    this.count.className = 'bp-count'
    text.append(head, this.count)
    const done = document.createElement('button')
    done.type = 'button'
    done.className = 'bp-done'
    done.textContent = 'Concluir'
    done.addEventListener('click', () => host.done())
    el.append(this.map, text, done)
    this.map.addEventListener('click', ev => {
      const i = this.blockOf(ev)
      if (i === undefined) return
      clearTimeout(this.clickTimer)
      if (ev.detail > 1) return // the double click decides
      this.clickTimer = setTimeout(() => { this.clickTimer = undefined; host.toggle(i) }, DOUBLE_MS)
    })
    this.map.addEventListener('dblclick', ev => {
      const i = this.blockOf(ev)
      if (i === undefined) return
      clearTimeout(this.clickTimer); this.clickTimer = undefined
      host.leaveInto(i)
    })
    host.parent.append(el)
    this.schedule()
  }

  private blockOf(ev: Event): number | undefined {
    const b = ev.target instanceof HTMLElement ? ev.target.closest<HTMLElement>('.bp-block') : null
    return b?.dataset.i !== undefined ? Number(b.dataset.i) : undefined
  }

  /** A redraw at the next frame (coalesced). */
  schedule(): void {
    if (this.frame) return
    this.frame = requestAnimationFrame(() => { this.frame = 0; this.draw() })
  }

  private draw(): void {
    const seen = this.host.read() // every read first...
    const at = this.element.getBoundingClientRect()
    const dodge = seen ? pillDodge({ x: at.x, y: at.y - this.dodge, width: at.width, height: at.height }, seen.blocked, 6) : 0
    this.draws++
    if (!seen) { this.map.replaceChildren(); this.count.textContent = ''; return }
    const rects = pillMap(seen.desk, seen.boards.map(b => b.rect), BOX)
    if (dodge !== this.dodge) { this.dodge = dodge; this.element.style.setProperty('--pill-dodge', `${dodge}px`) }
    const blocks = seen.boards.map((b, i) => { // ...then the writes
      const d = document.createElement('div')
      d.className = `bp-block${b.collapsed ? ' collapsed' : ''}${b.active ? ' active' : ''}${b.attention ? ' attention' : ''}`
      d.dataset.i = String(i)
      d.title = `${b.title}: ${b.collapsed ? 'clique expande' : 'clique recolhe'}; clique duplo conclui com ele em foco`
      const r = rects[i]!
      d.style.left = `${r.x}px`; d.style.top = `${r.y}px`; d.style.width = `${r.width}px`; d.style.height = `${r.height}px`
      return d
    })
    this.map.replaceChildren(...blocks)
    this.count.textContent = pillCount(seen.boards.length, seen.boards.filter(b => b.collapsed).length)
  }

  dispose(): void {
    if (this.frame) cancelAnimationFrame(this.frame)
    clearTimeout(this.clickTimer)
    this.element.remove()
  }
}
