// The plan drawn: the accordion of the issue's tab (and the same line, plain, in the light form). It is one section in the middle
// of a page that scrolls, so it has no scrolling of its own: it is given the page's scroller and reads where it is in it.
//
// Not the app's ListView (app/renderer/vscode-list-view.ts): that one scrolls itself, places rows absolutely and has their heights
// fixed beforehand, and here the height is what the text takes in a page that others share; only its range rule is used.
//
// Up to WINDOW_OVER rows all of them are in the DOM and nothing watches the scroll. Above it only those in view, some on each side
// and the one with the keyboard are; a space stands in the place of each stretch left out. A row's element lives as long as
// the row is drawn: a change repaints only the rows that differ. Every pass reads what it needs, writes, then reads once
// more: the positions of the rows drawn (they correct the guesses, and give the scroll what keeps the row the person is
// looking at where it was). That last reading is the layout the frame was going to do anyway, done once however many rows changed.
import { icon } from '../../../app/renderer/icons.ts'
import type { PlanView } from '../plan-walk.ts'
import { sameData } from './doc-rules.ts'
import { flashArrivals, sameNews } from './news-rules.ts'
import type { ItemStrips } from './item-strip.ts'
import { STATE_ICON, newsRing } from './marks.ts'
import {
  extentKey, isFold, OVERSCAN, piecesOf, planRows, reveal, rowAfter, rowDescription, rowName, spanAt, toggleFold, topsOf, WINDOW_OVER,
  NO_MARKS, type HoldMarks, type MilestoneRow, type Piece, type PlanFolds, type PlanList, type PlanRow, type RowSays, type RowSpan, type Space, type TaskRow,
} from './plan-rows.ts'
import { IMPEDE } from '../words.ts'

export interface PlanViewOptions {
  /** Where the plan goes; it belongs to the plan from here on (it becomes the tree). */
  root: HTMLElement
  /** The page's scroller. */
  scroller: HTMLElement
  /** The app's `ui.links.linkify`: a text as nodes, its links already with every gesture (following one included). */
  linkify(text: string): Node
  /** The signs at the end of every row: discuss it, copy its link, and what the person pinned. */
  strips: ItemStrips
  /** Right click (or the menu key) on an item, at page coordinates. The menu is built by whoever answers. */
  onMenu(id: string, at: { x: number; y: number }): void
  /** The folds of a restored tab, and each time the person (or a link) changes them. */
  folds?: PlanFolds
  onFolds?(folds: PlanFolds): void
  /** The person folded or unfolded a milestone or a run, and the rows are drawn: what is on show now may be seen. */
  onShown?(): void
  /** False when born in a tab that is not on show. */
  visible?: boolean
  /** The items whose block is being written: a row of theirs on show stays on show when the plan changes by itself. */
  writing?(): readonly string[]
  /** A row was made or repainted (not a run of finished ones): the row's own parts for whoever adds a sign or a block to it. */
  onRow?(row: PlanRowHook): void
}

/** What the plan gives a row's decorator: the row's element, the box of its signs, whether the item has a block, and where a block goes (under the row). */
export interface PlanRowHook { id: string; element: HTMLElement; actions: HTMLElement; block: boolean; mount(node: HTMLElement): void }

function el(tag: string, className: string, ...children: (Node | string)[]): HTMLElement {
  const e = document.createElement(tag)
  e.className = className
  e.append(...children)
  return e
}
const classed = (svg: SVGSVGElement, name: string): SVGSVGElement => { svg.classList.add(name); return svg }
const caret = (open: boolean): SVGSVGElement => classed(icon(open ? 'caret-down' : 'caret-right'), 'pa-car')

/** One row drawn. `card` (and its `body`) only for a milestone. */
interface Drawn { row: PlanRow; element: HTMLElement; main: HTMLElement; actions?: HTMLElement; card?: HTMLElement; body?: HTMLElement; why?: HTMLElement }

export class PlanAccordion {
  private readonly o: PlanViewOptions
  private view: PlanView | undefined
  private light = false
  private list: PlanList = { rows: [], at: new Map() }
  private openFolds: PlanFolds
  private visible: boolean
  /** What changed while out of sight: the ids, and the item a link asked for. */
  private stale = false
  private asked: string | undefined
  private readonly drawn = new Map<string, Drawn>()
  private readonly spaces = new Map<string, HTMLElement>()
  private readonly measured = new Map<string, number>()
  /** The rows in the DOM; all of them when there is no window. */
  private span: RowSpan = { start: 0, end: 0 }
  /** The row the Tab key stops at. */
  private active: string | undefined
  private hit: string | undefined
  private news: ReadonlySet<string> = new Set()
  private marks: HoldMarks = NO_MARKS
  /** The ids that just came into the news while the plan was on show: the rows that flash once. */
  private flash = new Set<string>()
  private watching: { resize: ResizeObserver; spaces: IntersectionObserver } | undefined
  private disposed = false

  constructor(options: PlanViewOptions) {
    this.o = options
    this.openFolds = options.folds ?? {}
    this.visible = options.visible ?? true
    const { root } = options
    root.classList.add('pa')
    root.setAttribute('role', 'tree')
    root.setAttribute('aria-label', 'Plano')
    for (const [type, on] of this.handlers) root.addEventListener(type, on)
  }

  get folds(): PlanFolds { return this.openFolds }

  /** The plan as it is now. `ids`: the items that changed (doc-rules `Applied.ids`; those of other sections do not matter here). */
  update(view: PlanView, ids: readonly string[], light = false, news: ReadonlySet<string> = this.news, again?: ReadonlySet<string>, marks: HoldMarks = NO_MARKS): void {
    if (this.disposed) return
    const before = this.view
    const marksMoved = !sameMarks(marks, this.marks)
    this.marks = marks
    const newsMoved = !sameNews(news, this.news) || [...again ?? []].some((id) => view.at.has(id))
    // A row that gains news flashes once, on show or when the tab comes back with it (the flash waits in the set for the drawing).
    if (newsMoved && before) {
      // An id that left the news before its row was drawn keeps its flash until its row is drawn; the set holds only ids of the plan.
      flashArrivals(this.flash, this.news, news, (id) => view.at.has(id), again)
    }
    this.news = news
    const touched = before === undefined || newsMoved || marksMoved || light !== this.light || ids.some((id) => view.at.has(id) || before.at.has(id))
    this.view = view
    this.light = light
    if (!touched) return
    for (const id of ids) if (!view.at.has(id)) for (const key of [id, `${id}*`, `${id}+`]) this.measured.delete(key)
    if (!this.visible) { this.stale = true; return }
    this.relist(new Set(ids))
  }

  /** The ids of the items whose rows are on show: the ones a person sees unfolded (a closed run or group hides what is inside). */
  shown(): string[] {
    const out: string[] = []
    for (const row of this.list.rows) if (row.kind !== 'run') out.push(row.key); else if (row.open) out.push(...row.ids)
    return out
  }

  /** The tab went out of sight or came back. Out of sight nothing is computed; back, what changed meanwhile is paid once. */
  setVisible(visible: boolean): void {
    if (visible === this.visible || this.disposed) return
    this.visible = visible
    if (!visible) { this.unwatch(); return }
    if (this.stale) this.relist(new Set())
    else if (this.windowed) { this.watch(); this.slide() }
    const asked = this.asked
    this.asked = undefined
    if (asked !== undefined) this.reveal(asked)
  }

  /** The keyboard goes to an item's row, when it is drawn. */
  focus(id: string): void { this.drawn.get(id)?.element.focus({ preventScroll: true }) }

  /** Opens the way to an item, scrolls to it and flashes it. False when the plan has no such item. */
  reveal(id: string): boolean {
    if (this.disposed || !this.view?.at.has(id)) return false
    if (!this.visible) { this.asked = id; return true }
    const folds = reveal(this.view, this.openFolds, id)
    this.active = id
    if (folds !== this.openFolds) { this.keepFolds(folds); this.relist(new Set(), undefined, id) }
    else this.draw({ with: id })
    const row = this.drawn.get(id)
    if (!row) return true
    this.drawn.get(this.hit ?? '')?.element.classList.remove('hit')
    row.element.scrollIntoView({ block: 'center' })
    this.slide(id)
    this.hit = id
    row.element.classList.add('hit')
    this.stopAt(id)
    return true
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.unwatch()
    for (const [type, on] of this.handlers) this.o.root.removeEventListener(type, on)
    this.o.root.replaceChildren()
    this.drawn.clear()
    this.spaces.clear()
    this.measured.clear()
  }

  // ---- what is on show ---------------------------------------------------------------------

  private get windowed(): boolean { return this.list.rows.length > WINDOW_OVER }

  /** The index of a row by its own key (`at` also answers for the items of a closed run). */
  private ownIndex(key: string): number | undefined {
    const i = this.list.at.get(key)
    return i !== undefined && this.list.rows[i]!.key === key ? i : undefined
  }

  private keepFolds(folds: PlanFolds): void {
    this.openFolds = folds
    this.o.onFolds?.(folds)
  }

  /**
   * The folds to draw by: the person's, with the way open to each row on show whose block is being written (a milestone that ends, a
   * finished neighbour, would fold it under her hands). `shut`: what she folds now, which stays folded. Nothing of this is kept.
   */
  private foldsToDraw(view: PlanView, shut: PlanRow | undefined): PlanFolds {
    let folds = this.openFolds
    for (const id of this.o.writing?.() ?? []) if (this.ownIndex(id) !== undefined && !(shut && holds(view, shut, id))) folds = reveal(view, folds, id)
    return folds
  }

  /** The rows again, from the plan and the folds. `hold`: the row that must not move (what was folded); else the first in view. `shut`: the row she folds. */
  private relist(changed: ReadonlySet<string>, hold?: string, show?: string, shut?: PlanRow): void {
    const view = this.view
    if (!view) return
    this.stale = false
    const old = this.list
    this.list = planRows(view, this.foldsToDraw(view, shut), this.light, this.news, this.marks)
    this.o.root.classList.toggle('light', this.light)
    const focused = this.o.root.contains(document.activeElement)
    if (this.active !== undefined && this.ownIndex(this.active) === undefined) {
      const to = rowAfter(old, view, this.list, this.active)
      this.active = to === undefined ? undefined : this.list.rows[to]!.key
    }
    this.draw({ changed, hold, with: show, old, focused })
    this.flash.clear()
  }

  private draw(how: { changed?: ReadonlySet<string>; hold?: string | undefined; with?: string | undefined; old?: PlanList; focused?: boolean } = {}): void {
    const { root, scroller } = this.o
    const { rows, at } = this.list
    const focused = how.focused ?? root.contains(document.activeElement)
    const windowed = this.windowed
    const page = scroller.getBoundingClientRect()
    let top = page.top - root.getBoundingClientRect().top
    // Nothing of the plan is above the edge: what is in view cannot be pushed, and there is nothing to keep in place.
    const anchor = top > 0 ? this.anchors(how.old ?? this.list, page, how.changed, how.hold).find((a) => this.ownIndex(a.key) !== undefined) : undefined
    if (!windowed) this.unwatch()
    // A pass draws by what is known of the heights; only when the real ones leave a hole in view is there another.
    for (let pass = 0; pass < 4; pass++) {
      const tops = windowed ? topsOf(rows, this.measured) : undefined
      // Where the edge will be once the anchor is back in its place: however much came in above it, it is in the window.
      if (tops && anchor) top = tops[this.ownIndex(anchor.key)!]! - (anchor.top - page.top)
      this.span = tops ? spanAt(tops, top, page.height, OVERSCAN) : { start: 0, end: rows.length }
      const pinned = new Set([focused ? this.active : undefined, how.with, ...(this.o.writing?.() ?? [])].map((key) => (key === undefined ? undefined : at.get(key))))
      const { start, end } = this.span
      this.place(piecesOf(rows, tops ?? topsOf(rows, this.measured), (i) => (i >= start && i < end) || pinned.has(i)))
      const kept = anchor && this.drawn.get(anchor.key)
      if (kept) {
        const moved = placeOf(kept) - anchor.top
        if (Math.abs(moved) >= 0.5) scroller.scrollTop += moved
      }
      if (!windowed) break
      this.measure()
      top = page.top - root.getBoundingClientRect().top
      if (this.covers(top, page.height)) break
    }
    if (windowed) this.watch()
    this.stopAt(this.active !== undefined && this.drawn.has(this.active) ? this.active : rows[windowed ? spanAt(topsOf(rows, this.measured), top, page.height, 0).start : 0]?.key)
    // The row with the keyboard was repainted, moved, or took the place of one that left.
    if (focused && !root.contains(document.activeElement)) this.drawn.get(this.active ?? '')?.element.focus({ preventScroll: true })
  }

  /** The rows in view with where each is, the ones that did not change first. Never the strip of an open milestone: it sticks to the edge. */
  private anchors(list: PlanList, page: DOMRect, changed: ReadonlySet<string> | undefined, hold: string | undefined): { key: string; top: number }[] {
    const held = hold === undefined ? undefined : this.drawn.get(hold)
    if (held) return [{ key: held.row.key, top: held.element.getBoundingClientRect().top }]
    const still: { key: string; top: number }[] = []
    const others: typeof still = []
    for (let i = this.span.start; i < this.span.end; i++) {
      const key = list.rows[i]?.key
      const d = key === undefined ? undefined : this.drawn.get(key)
      if (!d || (d.row.kind === 'milestone' && d.row.open)) continue
      const r = d.element.getBoundingClientRect()
      if (r.bottom <= page.top) continue
      if (r.top >= page.bottom) break
      ;(changed?.has(d.row.key) ? others : still).push({ key: d.row.key, top: r.top })
    }
    return [...still, ...others]
  }

  /** The real extents of the rows drawn one after the other. */
  private measure(): void {
    const { rows } = this.list
    let before: number | undefined
    for (let i = this.span.start; i < this.span.end; i++) {
      const d = this.drawn.get(rows[i]!.key)
      if (!d) { before = undefined; continue }
      const top = (d.card ?? d.element).getBoundingClientRect().top
      // Hidden, or in a page with no layout yet: every row is at the same place, and there is nothing to learn.
      if (before !== undefined && top > before) this.measured.set(extentKey(rows[i - 1]!), top - before)
      before = top
    }
  }

  private covers(top: number, height: number, spare = 0): boolean {
    const want = spanAt(topsOf(this.list.rows, this.measured), top, height, spare)
    return want.start >= this.span.start && want.end <= this.span.end
  }

  /** The page moved (or changed size): new rows only when the ones drawn are about to end. */
  private slide(hold?: string): void {
    if (!this.visible || !this.windowed) return
    const page = this.o.scroller.getBoundingClientRect()
    if (!this.covers(page.top - this.o.root.getBoundingClientRect().top, page.height, OVERSCAN >> 1)) this.draw({ hold, with: hold })
  }
  private readonly onScroll = (): void => this.slide()

  private watch(): void {
    if (this.watching) return
    const { scroller } = this.o
    scroller.addEventListener('scroll', this.onScroll, { passive: true })
    // The width changes the heights. The spaces come into view without a scroll when something above the plan gets shorter.
    const resize = new ResizeObserver(() => { this.measure(); this.slide() })
    resize.observe(scroller)
    const spaces = new IntersectionObserver((seen) => { if (seen.some((s) => s.isIntersecting)) this.slide() }, { root: scroller })
    for (const s of this.spaces.values()) spaces.observe(s)
    this.watching = { resize, spaces }
  }

  private unwatch(): void {
    if (!this.watching) return
    this.o.scroller.removeEventListener('scroll', this.onScroll)
    this.watching.resize.disconnect()
    this.watching.spaces.disconnect()
    this.watching = undefined
  }

  // ---- drawing ------------------------------------------------------------------------------

  /** Makes the plan's element hold exactly these pieces; what stays is not touched. */
  private place(pieces: readonly Piece[]): void {
    const { rows } = this.list
    const keep = new Set<string>()
    const spaces = new Set<string>()
    const nodes: HTMLElement[] = []
    const bodies: [HTMLElement, HTMLElement[]][] = []
    const space = (px: number, where: string): HTMLElement => {
      const key = `${where}|${spaces.size}`
      spaces.add(key)
      let e = this.spaces.get(key)
      if (!e) { e = el('div', 'pa-sp'); this.spaces.set(key, e); this.watching?.spaces.observe(e) }
      const height = `${px}px`
      if (e.style.height !== height) e.style.height = height
      return e
    }
    const row = (i: number): Drawn => { keep.add(rows[i]!.key); return this.rowOf(rows[i]!) }
    for (const p of pieces) {
      if ('space' in p) { nodes.push(space(p.space, '')); continue }
      const i = 'card' in p ? p.card : p.row
      const d = row(i)
      nodes.push(d.card ?? d.element)
      if (!('card' in p)) continue
      const inside = d.why ? [d.why] : []
      for (const b of p.body) {
        if ('space' in (b as Space)) { inside.push(space((b as Space).space, d.row.key)); continue }
        inside.push(row((b as { row: number }).row).element)
      }
      bodies.push([d.body!, inside])
    }
    for (const [key, d] of this.drawn) {
      if (keep.has(key)) continue
      ;(d.card ?? d.element).remove()
      this.drawn.delete(key)
      if (this.hit === key) this.hit = undefined
    }
    for (const [key, e] of this.spaces) if (!spaces.has(key)) { this.watching?.spaces.unobserve(e); e.remove(); this.spaces.delete(key) }
    fill(this.o.root, nodes)
    for (const [body, inside] of bodies) fill(body, inside)
  }

  /** The drawn row, painted again only when it differs. */
  private rowOf(row: PlanRow): Drawn {
    let d = this.drawn.get(row.key)
    if (d && d.row.kind !== row.kind) { (d.card ?? d.element).remove(); d = undefined }
    let touched = false
    if (!d) {
      const main = el('div', 'pa-main')
      const element = el('div', '', main)
      element.setAttribute('role', 'treeitem')
      element.tabIndex = -1
      element.dataset.key = row.key
      d = { row, element, main }
      if (row.kind !== 'run') {
        d.actions = this.o.strips.make(row.key)
        element.append(d.actions)
      }
      if (row.kind === 'milestone') d.card = el('div', '', element)
      this.drawn.set(row.key, d)
      this.paint(d, row)
      touched = true
    } else if (!sameData(d.row, row) || (row.kind !== 'run' && this.flash.has(row.key))) { this.paint(d, row, d.row); if (d.actions) this.o.strips.update(d.actions, row.key); touched = true }
    d.row = row
    if (touched && d.actions && this.o.onRow) {
      const { element, card } = d
      this.o.onRow({ id: row.key, element, actions: d.actions, block: row.block === true, mount: (node) => { if (card) element.after(node); else element.append(node) } })
    }
    return d
  }

  private paint(d: Drawn, row: PlanRow, was?: PlanRow): void {
    const { element, main } = d
    const set = (name: string, value: string | undefined): void => {
      if (value === undefined || value === '') { if (element.hasAttribute(name)) element.removeAttribute(name) } else if (element.getAttribute(name) !== value) element.setAttribute(name, value)
    }
    set('aria-level', String(row.level))
    set('aria-posinset', String(row.pos))
    set('aria-setsize', String(row.size))
    set('aria-expanded', isFold(row) ? String(row.open === true) : undefined)
    set('aria-label', row.news ? `${rowName(row)}, novidade` : rowName(row))
    set('aria-description', rowDescription(row))
    set('aria-current', row.kind === 'milestone' && row.here ? 'step' : undefined)
    // A neighbour came or went: only the numbers above changed, not what is seen.
    const seen = (r: PlanRow): unknown => ({ ...r, pos: 0, size: 0, level: 0, up: '', card: '' })
    const flashing = (row.kind !== 'run' && this.flash.delete(row.key)) || element.classList.contains('flash')
    if (was && sameData(seen(was), seen(row)) && (!flashing || element.classList.contains('flash'))) return
    const hit = (element.classList.contains('hit') ? ' hit' : '') + (row.news ? ' news' : '') + (flashing ? ' flash' : '')
    if (row.kind === 'run') {
      element.className = `pa-f${hit}`
      element.dataset.fold = ''
      main.replaceChildren(caret(row.open), classed(STATE_ICON.done(), 'pa-g'), ...(row.news ? [newsRing()] : []), el('b', '', row.label), ...(row.open ? [] : [el('span', 'pa-peek', row.peek)]))
      return
    }
    element.className = `it pa-r pa-${row.state}${row.kind === 'task' ? ' pa-t' : ''}${hit}`
    if (row.kind === 'milestone') this.paintMilestone(d, row)
    else this.paintTask(d, row)
  }

  private paintMilestone(d: Drawn, row: MilestoneRow): void {
    d.card!.className = `pa-m ${row.state}${row.open ? ' open' : ''}${row.here ? ' here' : ''}`
    d.main.className = 'pa-main pa-hd'
    d.main.dataset.fold = ''
    const { counts: c } = row
    const bar = el('span', 'pa-bar')
    for (const s of ['done', 'doing', 'blocked'] as const) {
      if (c[s] === 0) continue
      const part = el('i', s)
      part.style.width = `${(c[s] / c.all) * 100}%`
      bar.append(part)
    }
    const waits = !row.open && row.state === 'planned' && row.why ? [el('span', 'pa-ln wait', el('span', '', this.o.linkify(row.why)))] : []
    d.main.replaceChildren(
      caret(row.open), classed(STATE_ICON[row.state](), 'pa-g'), el('span', 'pa-ti', ...(row.news ? [newsRing()] : []), this.o.linkify(row.text)),
      el('span', 'pa-pr', bar, el('span', 'pa-n', `${c.done}/${c.all}`)), el('span', 'pa-st', row.word), ...row.says.map(says), ...waits,
    )
    if (!row.open) {
      d.body?.remove()
      delete d.body
      delete d.why
      return
    }
    if (!d.body) { d.body = el('div', 'pa-b'); d.card!.append(d.body) }
    if (row.why) d.why = el('div', 'pa-why', this.o.linkify(row.why))
    else delete d.why
  }

  private paintTask(d: Drawn, row: TaskRow): void {
    if (row.indent > 0) d.element.style.setProperty('--pa-in', String(row.indent))
    else d.element.style.removeProperty('--pa-in')
    const text = el('span', 'pa-tx')
    if (row.news) text.append(newsRing())
    if (row.open === undefined) text.append(this.o.linkify(row.text))
    else {
      const title = el('span', 'pa-tt', this.o.linkify(row.text), el('span', 'pa-n', `${row.counts!.done}/${row.counts!.all}`), caret(row.open))
      title.dataset.fold = ''
      text.append(title, ...row.says.map(says))
    }
    d.main.className = row.mark ? 'pa-main marked' : 'pa-main'
    // Taken by the list that holds the plan (sections.ts), which knows where the block is.
    if (row.mark) {
      const b = Object.assign(el('button', 'pa-why pa-see', row.mark) as HTMLButtonElement, { type: 'button', title: IMPEDE.see })
      b.dataset.see = row.key
      b.setAttribute('aria-label', `${IMPEDE.see}: ${row.mark}`)
      b.tabIndex = this.active === row.key ? 0 : -1
      text.append(b)
    } else if (row.why) text.append(el('span', 'pa-why', this.o.linkify(row.why)))
    d.main.replaceChildren(classed(STATE_ICON[row.state](), 'pa-g'), text, ...(row.word ? [Object.assign(el('span', 'pa-st', row.word), { title: row.word })] : []))
  }

  // ---- gestures -----------------------------------------------------------------------------

  private keyOf(target: EventTarget | null): string | undefined {
    return (target as HTMLElement | null)?.closest<HTMLElement>('[data-key]')?.dataset.key
  }

  /** The Tab key enters the plan by one row, and only that row's sign is in the Tab order. */
  private stopAt(key: string | undefined): void {
    if (key !== undefined) this.active = key
    for (const [k, d] of this.drawn) {
      const index = k === key ? 0 : -1
      if (d.element.tabIndex !== index) d.element.tabIndex = index
      if (d.actions) this.o.strips.tab(d.actions, index)
      if (d.row.kind === 'task' && d.row.mark) { const see = d.main.querySelector<HTMLElement>('.pa-see'); if (see) see.tabIndex = index }
    }
  }

  private toggle(row: PlanRow): void {
    if (!this.view || !isFold(row)) return
    const opens = row.open !== true
    this.keepFolds(toggleFold(this.view, this.openFolds, row))
    this.active = row.key
    this.relist(new Set(), row.key, undefined, opens ? undefined : row)
    if (opens) this.drawn.get(row.key)?.body?.classList.add('in')
    this.o.onShown?.()
  }

  private go(index: number): void {
    const row = this.list.rows[Math.max(0, Math.min(index, this.list.rows.length - 1))]
    if (!row) return
    this.active = row.key
    if (!this.drawn.has(row.key)) this.draw({ with: row.key })
    const d = this.drawn.get(row.key)
    if (!d) return
    d.element.focus({ preventScroll: true })
    d.element.scrollIntoView({ block: 'nearest' })
    this.slide(row.key)
  }

  private readonly onClick = (ev: Event): void => {
    const target = ev.target as HTMLElement
    const key = this.keyOf(target)
    if (key === undefined) return
    if (this.o.strips.click(target)) return
    if (target.closest('a') || !target.closest('[data-fold]')) return
    const row = this.drawn.get(key)?.row
    if (row) this.toggle(row)
  }

  private readonly onContextMenu = (ev: Event): void => {
    const key = this.keyOf(ev.target)
    if (ev.defaultPrevented || key === undefined || this.drawn.get(key)?.row.kind === 'run') return
    ev.preventDefault()
    const { clientX: x, clientY: y } = ev as MouseEvent
    this.o.onMenu(key, { x, y })
  }

  private readonly onKeydown = (ev: Event): void => {
    const e = ev as KeyboardEvent
    if (e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return
    const key = this.keyOf(e.target)
    const index = key === undefined ? undefined : this.list.at.get(key)
    const row = index === undefined ? undefined : this.list.rows[index]
    if (index === undefined || !row) return
    // On a link or on the sign, Enter and Space are theirs.
    const inside = (e.target as HTMLElement).dataset.key === undefined
    switch (e.key) {
      case 'ArrowDown': this.go(index + 1); break
      case 'ArrowUp': this.go(index - 1); break
      case 'Home': this.go(0); break
      case 'End': this.go(this.list.rows.length - 1); break
      case 'ArrowRight':
        if (row.open === false) this.toggle(row)
        else if (row.open) this.go(index + 1)
        break
      case 'ArrowLeft':
        if (row.open) this.toggle(row)
        else if (row.up !== undefined) this.go(this.list.at.get(row.up) ?? index)
        break
      case 'Enter': case ' ':
        if (inside || !isFold(row)) return
        this.toggle(row)
        break
      default: return
    }
    e.preventDefault()
  }

  private readonly onFocusIn = (ev: Event): void => {
    const key = this.keyOf(ev.target)
    if (key !== undefined && this.drawn.has(key)) this.stopAt(key)
  }

  /** The flash ends by itself (its animation is the clock). */
  private readonly onAnimationEnd = (ev: Event): void => {
    if ((ev as AnimationEvent).animationName === 'pa-flash') (ev.target as HTMLElement).classList.remove('flash')
    if ((ev as AnimationEvent).animationName !== 'pa-hit' || this.hit === undefined) return
    this.drawn.get(this.hit)?.element.classList.remove('hit')
    this.hit = undefined
  }

  private readonly handlers: readonly (readonly [string, (ev: Event) => void])[] = [
    ['click', this.onClick], ['contextmenu', this.onContextMenu], ['keydown', this.onKeydown], ['focusin', this.onFocusIn], ['animationend', this.onAnimationEnd],
  ]
}

const sameMarks = (a: HoldMarks, b: HoldMarks): boolean => a === b || (a.size === b.size && [...a].every(([id, m]) => { const o = b.get(id); return o?.text === m.text && o.word === m.word }))

/** Where a row's own place is: an open milestone's strip may be stuck to the edge, and its card is not (1 = the card's border). */
const placeOf = (d: Drawn): number => (d.card ? d.card.getBoundingClientRect().top + 1 : d.element.getBoundingClientRect().top)

const says = (s: RowSays): HTMLElement => el('span', `pa-ln ${s.state}`,
  el('b', '', `${s.label}${s.more > 0 ? ` ${s.more + 1}` : ''}`), ` ${s.text}`,
  ...(s.why ? [el('span', '', `: ${s.why}`)] : []), ...(s.more > 0 ? [el('span', '', ` e mais ${s.more}`)] : []))

/** Folding this row hides the item: one of a run, or under one of it, or under the group. */
function holds(view: PlanView, row: PlanRow, id: string): boolean {
  const own = row.kind === 'run' ? row.ids : [row.key]
  for (let cur: string | undefined = id; cur !== undefined; cur = view.nodes[view.at.get(cur) ?? -1]?.item.parent) {
    if (own.includes(cur) && (cur !== id || row.kind === 'run')) return true
  }
  return false
}

/** The children of `parent` become these, in this order; one already in its place is not moved (a move would take the focus from it). */
function fill(parent: HTMLElement, nodes: readonly HTMLElement[]): void {
  const keep = new Set<Element>(nodes)
  for (const child of [...parent.children]) if (!keep.has(child)) child.remove()
  let at = parent.firstElementChild
  for (const node of nodes) {
    if (node === at) at = at.nextElementSibling
    else parent.insertBefore(node, at)
  }
}
