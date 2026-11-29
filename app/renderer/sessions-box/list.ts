// The sessions box's list (DOM): a table of fixed-height rows with a WINDOW of row elements. The pool's size follows the
// viewport's height only (rules.ts poolSize), so the DOM holds the same number of row elements with 30 or 3000 sessions;
// element `i % P` shows display line `i`, so scrolling one line rebinds one element (a transform and a few textContent
// writes, no layout read). The list holds only the rows the daemon sent for the window in view plus a margin (`Loaded`);
// lines it does not hold yet show as empty placeholders until the page arrives. It never asks the daemon itself: it tells
// the view which rows it needs (`onNeed`), and the view asks.
import type { SessionRow } from '../../../src/daemon/sessions-query.ts'
import { deskLabel } from '../../../src/daemon/sessions-query.ts'
import { titleOf } from '../quick-menu-rules.ts'
import {
  ROW_PX, creatorLabel, durationOf, formatAgo, formatDuration, formatMemory, layoutOf, lineAt, lineOfRow, plural, poolSize,
  rowsOfLines, stateLabel, visibleRange, type Layout, type Loaded,
} from './rules.ts'

export interface ListHost {
  /** Rows [from, to) (query order) are in view and not held: the view asks the daemon for them. */
  onNeed(from: number, to: number): void
  /** The person focused a row (click, arrows). */
  onFocus(row: SessionRow): void
  /** A row's own gesture: go to the session, or peek at it. `el`: the row, for the peek card's anchor. */
  onAct(act: 'go' | 'peek', row: SessionRow, el: HTMLElement): void
  /** A click on a row, read by the view's gesture rule (focus / go / peek / nothing). */
  actOf(ev: MouseEvent): 'focus' | 'go' | 'peek' | undefined
}

interface RowEl extends HTMLDivElement {
  _line: number
  _id: string | undefined
  _c: { st: HTMLElement; w: HTMLElement; nm: HTMLElement; kd: HTMLElement; dk: HTMLElement; cr: HTMLElement; ac: HTMLElement; du: HTMLElement; me: HTMLElement; g: HTMLElement }
}

function span(className: string): HTMLSpanElement {
  const s = document.createElement('span')
  s.className = className
  return s
}

function setText(e: HTMLElement, t: string): void {
  if (e.textContent !== t) e.textContent = t
}

export class SessionsList {
  readonly element: HTMLElement
  readonly head: HTMLElement
  readonly scroller: HTMLElement
  private readonly spacer: HTMLElement
  private readonly emptyEl: HTMLElement
  private readonly pool: RowEl[] = []
  private layout: Layout = { length: 0, heads: [] }
  private loaded: Loaded = { offset: 0, count: 0 }
  private rows: SessionRow[] = []
  private viewportPx = 0
  private raf = 0
  private focusId: string | undefined
  private now = Date.now()
  private readonly host: ListHost

  constructor(host: ListHost) {
    this.host = host
    this.element = document.createElement('div')
    this.element.className = 'sb-center'
    this.head = document.createElement('div')
    this.head.className = 'sb-head sb-grid'
    // The checkbox column is there for the next milestone (selection); hidden until then.
    this.head.innerHTML = '<span class="c-chk"></span><button type="button" class="hc" data-order="state">Estado</button><button type="button" class="hc" data-order="name">Nome</button><span>Tipo</span><span>Onde</span><span>De quem</span><button type="button" class="hc r" data-order="activity">Últ. atividade</button><span class="r">Duração</span><button type="button" class="hc r" data-order="memory">Memória</button>'
    this.scroller = document.createElement('div')
    this.scroller.className = 'sb-list'
    this.scroller.tabIndex = 0
    this.scroller.setAttribute('role', 'grid')
    this.scroller.setAttribute('aria-label', 'Lista de sessões (setas movem, Enter vai para a guia)')
    this.spacer = document.createElement('div')
    this.spacer.className = 'sb-spacer'
    this.scroller.append(this.spacer)
    this.emptyEl = document.createElement('div')
    this.emptyEl.className = 'sb-empty'
    this.emptyEl.hidden = true
    this.element.append(this.head, this.scroller, this.emptyEl)

    this.scroller.addEventListener('scroll', () => this.schedule(), { passive: true })
    this.scroller.addEventListener('click', ev => {
      const r = this.rowOf(ev.target)
      if (!r) return
      const act = this.host.actOf(ev)
      if (!act) return
      ev.preventDefault()
      if (act === 'focus') this.setFocus(r.row)
      else this.host.onAct(act, r.row, r.el)
    })
    this.scroller.addEventListener('dblclick', ev => {
      const r = this.rowOf(ev.target)
      if (r) this.host.onAct('go', r.row, r.el)
    })
    this.scroller.addEventListener('keydown', ev => this.onKey(ev))
    new ResizeObserver(() => this.measure()).observe(this.scroller)
  }

  private rowOf(target: EventTarget | null): { row: SessionRow; el: HTMLElement } | undefined {
    const el = (target as HTMLElement | null)?.closest<RowEl>('.sb-row')
    if (!el || el._id === undefined) return undefined
    const row = this.rowById(el._id)
    return row ? { row, el } : undefined
  }

  private rowById(id: string): SessionRow | undefined {
    return this.rows.find(r => r.slotId === id)
  }

  private rowAtIndex(i: number): SessionRow | undefined {
    const k = i - this.loaded.offset
    return k >= 0 && k < this.rows.length ? this.rows[k] : undefined
  }

  /** The viewport's height (on resize): the pool grows to cover it; it never depends on the number of sessions. */
  private measure(): void {
    const h = this.scroller.clientHeight
    if (h === this.viewportPx) return
    this.viewportPx = h
    const need = poolSize(h)
    while (this.pool.length < need) this.pool.push(this.makeRow())
    for (const el of this.pool) el._line = -1
    this.render()
  }

  private makeRow(): RowEl {
    const el = document.createElement('div') as RowEl
    el.className = 'sb-row sb-grid'
    el.setAttribute('role', 'row')
    const st = span('c-st'); const w = span('w'); st.append(span('dot'), w)
    const c = { st, w, nm: span('c-nm'), kd: span('c-kd'), dk: span('c-dk'), cr: span('c-cr'), ac: span('c-ac r'), du: span('c-du r'), me: span('c-me r'), g: span('c-g') }
    el.append(span('c-chk'), st, c.nm, c.kd, c.dk, c.cr, c.ac, c.du, c.me, c.g)
    el._c = c
    el._line = -1
    el._id = undefined
    el.style.display = 'none'
    this.spacer.append(el)
    return el
  }

  /** A new result: the layout (total and groups) and the rows of the window it carries. `keepScroll`: a page while scrolling. */
  setResult(total: number, groups: Parameters<typeof layoutOf>[1], offset: number, rows: SessionRow[], keepScroll: boolean): void {
    this.layout = layoutOf(total, groups)
    this.loaded = { offset, count: rows.length }
    this.rows = rows
    this.now = Date.now()
    this.spacer.style.height = `${this.layout.length * ROW_PX}px`
    if (!keepScroll) this.scroller.scrollTop = 0
    for (const el of this.pool) el._line = -1
    this.render()
  }

  /** A page of rows for the same layout (scrolling): only the held window changes. */
  setPage(offset: number, rows: SessionRow[]): void {
    this.loaded = { offset, count: rows.length }
    this.rows = rows
    this.now = Date.now()
    for (const el of this.pool) el._line = -1
    this.render()
  }

  setEmpty(text: string | undefined): void {
    this.emptyEl.hidden = !text
    setText(this.emptyEl, text ?? '')
  }

  /** The rows held now (the "N mudaram" check compares them with a fresh query of the same window). */
  held(): { loaded: Loaded; rows: readonly SessionRow[] } { return { loaded: this.loaded, rows: this.rows } }

  /** The rows in view (query order, end exclusive). */
  inView(): { from: number; to: number } {
    const { first, end } = visibleRange(this.scroller.scrollTop, this.viewportPx, this.layout.length)
    return rowsOfLines(this.layout, first, end)
  }

  private schedule(): void {
    if (this.raf) return
    this.raf = requestAnimationFrame(() => { this.raf = 0; this.render() })
  }

  private render(): void {
    const P = this.pool.length
    if (!P) return
    const { first } = visibleRange(this.scroller.scrollTop, this.viewportPx, this.layout.length)
    for (let i = first; i < first + P; i++) {
      const el = this.pool[i % P]!
      if (i >= this.layout.length) {
        if (el.style.display !== 'none') { el.style.display = 'none'; el._line = -1; el._id = undefined; delete el.dataset.slot; el.className = 'sb-row sb-grid' }
        continue
      }
      if (el._line !== i) this.bind(el, i)
    }
    const want = rowsOfLines(this.layout, first, Math.min(this.layout.length, first + P))
    if (want.to > want.from && (want.from < this.loaded.offset || want.to > this.loaded.offset + this.loaded.count)) this.host.onNeed(want.from, want.to)
  }

  private bind(el: RowEl, i: number): void {
    if (el.style.display === 'none') el.style.display = ''
    el.style.transform = `translateY(${i * ROW_PX}px)`
    el._line = i
    const c = el._c
    const line = lineAt(this.layout, i)!
    if (line.kind === 'group') {
      el._id = undefined
      delete el.dataset.slot
      el.className = 'sb-row sb-grid grp'
      const g = line.group
      setText(c.g, `${g.label} · ${plural(g.count, 'sessão', 'sessões')}${g.memoryMB > 0 ? ` · ${formatMemory(g.memoryMB)}` : ''}`)
      return
    }
    const r = this.rowAtIndex(line.row)
    if (!r) {
      el._id = undefined
      delete el.dataset.slot
      el.className = 'sb-row sb-grid loading'
      for (const k of ['w', 'nm', 'kd', 'dk', 'cr', 'ac', 'du', 'me'] as const) setText(c[k], '')
      return
    }
    el._id = r.slotId
    el.dataset.slot = r.slotId
    el.className = `sb-row sb-grid st-${r.state}${r.slotId === this.focusId ? ' focus' : ''}`
    setText(c.w, stateLabel(r.state))
    const t = titleOf(r.name, r.start)
    setText(c.nm, t.title)
    c.nm.title = t.title
    c.nm.classList.toggle('anon', t.anonymous)
    setText(c.kd, r.kind)
    setText(c.dk, deskLabel(r.deskKey, r.deskName))
    setText(c.cr, creatorLabel(r.creator))
    setText(c.ac, r.activity ? formatAgo(this.now - r.activity) : '—')
    const d = durationOf(r.createdAt, r.endedAt, this.now)
    setText(c.du, d === undefined ? '—' : formatDuration(d))
    setText(c.me, r.memoryMB ? formatMemory(r.memoryMB) : '—')
  }

  focused(): SessionRow | undefined { return this.focusId ? this.rowById(this.focusId) : undefined }

  setFocus(row: SessionRow | undefined): void {
    const old = this.focusId
    this.focusId = row?.slotId
    for (const el of this.pool) if (el._id !== undefined && (el._id === old || el._id === this.focusId)) el.classList.toggle('focus', el._id === this.focusId)
    if (row) this.host.onFocus(row)
  }

  private onKey(ev: KeyboardEvent): void {
    if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp' && ev.key !== 'Enter') return
    ev.preventDefault()
    const cur = this.focused()
    if (ev.key === 'Enter') { if (cur) { const el = this.pool.find(e => e._id === cur.slotId); this.host.onAct('go', cur, el ?? this.scroller) } return }
    const curIndex = cur ? this.loaded.offset + this.rows.indexOf(cur) : -1
    const next = this.rowAtIndex(cur ? curIndex + (ev.key === 'ArrowDown' ? 1 : -1) : this.inView().from)
    if (!next) return
    const line = lineOfRow(this.layout, this.loaded.offset + this.rows.indexOf(next))
    const top = line * ROW_PX
    if (top < this.scroller.scrollTop) this.scroller.scrollTop = top
    else if (top + ROW_PX > this.scroller.scrollTop + this.viewportPx) this.scroller.scrollTop = top + ROW_PX - this.viewportPx
    this.setFocus(next)
  }

  /** What the e2e reads: row elements in the DOM, and how many show a session. */
  domRows(): number { return this.pool.length }
}
