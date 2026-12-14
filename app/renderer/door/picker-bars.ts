// The action bars of the picker's rows (`PickSpec.rowMenu`): one per row drawn, made with the row and gone with it, so a long list
// has only the bars of its window. A bar's holder moves into the row's new element when the list is drawn again (its "⋯" may have
// a menu open). The bar is the app's own (action-bar.ts); row-bar-rules.ts says what a row's bar adds to it.
import type { ActionBar, createActionBar } from '../action-bar.ts'
import type { ContextMenuRow, PickItem } from '../ext-api.ts'
import { barButtons, rowBarEntries, rowBarWidth, rowById, rowShare } from '../row-bar-rules.ts'

export interface PickerBarsOptions<T> {
  /** The app's bar (given, so this file loads without the icons). */
  create: typeof createActionBar
  surface: { id: string; label: string }
  /** The rows of a row's menu (`PickSpec.rowMenu`). */
  rows(item: PickItem<T>, at?: { x: number; y: number }): readonly ContextMenuRow[]
  /** Opens the row's menu without the strip under its "⋯"; with `rows`, the submenu of a pinned group. */
  open(item: PickItem<T>, x: number, y: number, opener: HTMLElement, rows?: ContextMenuRow[]): void
  /** Runs a pin's row: with the box open or after it closed. */
  run(id: string, run: () => void): void
  /** The list, which keeps the widest bar's width (`--pk-bar-w`): every row reserves the same place, as far as its name leaves it. */
  list: HTMLElement
}

interface Rec<T> { item: PickItem<T>; holder: HTMLElement; bar?: ActionBar; width: number; /** The drawn row whose room was already shared. */ shared?: HTMLElement }

export class PickerBars<T> {
  private readonly recs = new Map<unknown, Rec<T>>()
  private readonly o: PickerBarsOptions<T>
  private width = 0
  private listWidth = 0
  private readonly ro: ResizeObserver | undefined

  constructor(o: PickerBarsOptions<T>) {
    this.o = o
    this.ro = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => { if (o.list.clientWidth !== this.listWidth) this.share() })
    this.ro?.observe(o.list)
  }

  /** How many rows have a bar now. */
  get size(): number { return [...this.recs.values()].filter(r => r.bar).length }

  /** The place of the row's bar, for the row being drawn; with nothing in it when the row has no menu (the columns stay aligned). */
  holder(item: PickItem<T>): HTMLElement {
    const held = this.recs.get(item.value)
    if (held) {
      if (held.item !== item) { held.item = item; this.draw(held) }
      return held.holder
    }
    const holder = document.createElement('span')
    holder.className = 'pk-bar'
    const rec: Rec<T> = { item, holder, width: 0 }
    this.recs.set(item.value, rec)
    this.draw(rec)
    return holder
  }

  /** The "⋯" of a row in view. */
  more(item: PickItem<T>): HTMLElement | undefined {
    return this.recs.get(item.value)?.holder.querySelector<HTMLElement>('.pk-more') ?? undefined
  }

  /** What the rows say changed: the bars in view are drawn again. */
  refresh(): void { for (const r of this.recs.values()) this.draw(r); this.share() }

  /** After the list was drawn: the bars of the rows that left it go. */
  sweep(): void {
    for (const [value, r] of this.recs) if (!this.o.list.contains(r.holder)) { r.bar?.dispose(); this.recs.delete(value) }
    this.measure()
    this.share()
  }

  dispose(): void {
    this.ro?.disconnect()
    for (const r of this.recs.values()) r.bar?.dispose()
    this.recs.clear()
  }

  private draw(rec: Rec<T>): void {
    // One read of the menu's rows per drawing: the bar takes the ones just read.
    const rows = this.o.rows(rec.item)
    if (rows.length === 0) {
      rec.bar?.dispose()
      rec.bar = undefined
      rec.width = 0
      rec.shared = undefined
      rec.holder.replaceChildren()
      return
    }
    if (rec.bar) { rec.bar.refresh(); return }
    let first: readonly ContextMenuRow[] | undefined = rows
    const bar = this.o.create({
      surface: this.o.surface, label: `Ações de ${rec.item.label}`, moreLabel: `Mais ações de ${rec.item.label}`, moreClass: 'pk-more',
      entries: () => { const r = first ?? this.o.rows(rec.item); first = undefined; return rowBarEntries(r, id => this.act(rec, id)) },
      openMenu: (x, y, opener, sub) => this.o.open(rec.item, x, y, opener, sub),
      onRefresh: () => { if (rec.bar) this.drawn(rec) },
    })
    rec.bar = bar
    rec.shared = undefined
    rec.holder.append(bar.element)
    this.drawn(rec)
  }

  /** The buttons are new: out of the Tab order (the box's field is the only stop), and the place they ask for. */
  private drawn(rec: Rec<T>): void {
    const el = rec.bar!.element
    for (const b of el.querySelectorAll<HTMLElement>('button.ab-act')) b.tabIndex = -1
    const w = rowBarWidth(barButtons(el))
    if (w === rec.width) return
    rec.width = w
    this.measure()
  }

  private measure(): void {
    const w = Math.max(0, ...[...this.recs.values()].map(r => r.width))
    if (w === this.width) return
    this.width = w
    this.o.list.style.setProperty('--pk-bar-w', `${w}px`)
    this.share(true)
  }

  /**
   * Shares each row's room between the name, the detail and the bar (row-bar-rules.ts rowShare). A row is measured once per drawing,
   * and again when the list's width or the bars' place changed; every read comes before the first write.
   */
  private share(again = false): void {
    const width = this.o.list.clientWidth
    const all = again || width !== this.listWidth
    this.listWidth = width
    const out: (() => void)[] = []
    for (const r of this.recs.values()) {
      const li = r.holder.parentElement
      if (!li || (!all && r.shared === li)) continue
      const text = li.querySelector<HTMLElement>('.pk-text')
      const name = text?.querySelector<HTMLElement>('.pk-label')
      // The text takes all the bar leaves, so the two together are the same whatever is folded now. Not placed yet: no width.
      const room = (text?.clientWidth ?? 0) + r.holder.clientWidth
      if (!name || room === 0) continue
      const line = li.clientWidth
      // A whole text's width is a fraction that scrollWidth rounds: one pixel more keeps the ellipsis away.
      const s = rowShare({ line, room, name: name.scrollWidth + 1, detail: text!.querySelector<HTMLElement>('.pk-detail')?.scrollWidth ?? 0, want: this.width, bar: r.bar !== undefined })
      out.push(() => { r.shared = li; r.holder.style.width = `${s.bar}px`; li.classList.toggle('no-detail', !s.detail) })
    }
    for (const write of out) write()
  }

  /** A pin pressed: the row as it is now, with its popover at the button. */
  private act(rec: Rec<T>, id: string): void {
    const b = [...rec.holder.querySelectorAll<HTMLElement>('button.ab-act')].find(x => x.dataset.id === id && !x.hidden) ?? this.more(rec.item)
    const r = b?.getBoundingClientRect()
    const row = rowById(this.o.rows(rec.item, { x: r?.left ?? 0, y: r?.bottom ?? 0 }), id)
    if (row && !row.disabled) this.o.run(id, () => row.run())
  }
}
