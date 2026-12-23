// The action bars of the members' rows in the channel's view (the members' column). A row gets a holder at once and its bar only
// while it is in view (one observer for all the rows), so a long list costs what shows and not what it has. The holder is kept
// across redraws: the row is drawn again around it. The rows of the members' box have theirs by the picker (door/picker-bars.ts).
import { barButtons, rowBarWidth } from '../../../app/renderer/row-bar-rules.ts'
import type { HostBar } from './host.ts'
import type { MemberRow } from './view-model.ts'

/** A member's row: `m` is the member now (undefined: the agent is no member any more, so no bar). */
export interface MemberBarRow { readonly id: string; m: MemberRow | undefined; readonly holder: HTMLElement }

interface Rec extends MemberBarRow { sig: string; bar?: HostBar; seen: boolean }

export interface MemberBarsOptions {
  /** Builds the bar of a row in view (the app's action bar on the member's surface). */
  build(row: MemberBarRow & { m: MemberRow }, onRefresh: () => void): HostBar | undefined
  /** What the rows of the member's menu depend on: the bar is drawn again only when it changes. */
  sign(m: MemberRow): string
}

/** How far out of view a row has its bar ready. */
const AHEAD = '160px'

export class MemberBars {
  private readonly recs = new Map<string, Rec>()
  private readonly byHolder = new WeakMap<Element, Rec>()
  private readonly io: IntersectionObserver | undefined
  private readonly o: MemberBarsOptions

  constructor(o: MemberBarsOptions) {
    this.o = o
    this.io = typeof IntersectionObserver === 'undefined' ? undefined : new IntersectionObserver(entries => {
      for (const e of entries) {
        const rec = this.byHolder.get(e.target)
        if (!rec) continue
        rec.seen = e.isIntersecting
        this.settle(rec)
      }
    }, { rootMargin: AHEAD })
  }

  /** How many rows have a bar now. */
  get size(): number { let n = 0; for (const r of this.recs.values()) if (r.bar) n++; return n }

  /** The place of the bar in the row being drawn. */
  holder(m: MemberRow): HTMLElement {
    let rec = this.recs.get(m.id)
    if (!rec) {
      const holder = document.createElement('span')
      holder.className = 'ch-mbar'
      rec = { id: m.id, m: undefined, holder, sig: '', seen: this.io === undefined }
      this.recs.set(m.id, rec)
      this.byHolder.set(holder, rec)
      this.io?.observe(holder)
    }
    this.put(rec, m)
    return rec.holder
  }

  /** The members changed: every row takes its member as it is now. */
  sync(find: (id: string) => MemberRow | undefined): void { for (const rec of this.recs.values()) this.put(rec, find(rec.id)) }

  /** After the rows were drawn under `root`: the ones that are gone let their bars go. */
  prune(root: HTMLElement): void {
    for (const [id, rec] of this.recs) if (!root.contains(rec.holder)) { this.drop(rec); this.io?.unobserve(rec.holder); this.recs.delete(id) }
  }

  dispose(): void {
    this.io?.disconnect()
    for (const rec of this.recs.values()) rec.bar?.dispose()
    this.recs.clear()
  }

  private put(rec: Rec, m: MemberRow | undefined): void {
    rec.m = m
    const sig = m ? this.o.sign(m) : ''
    const changed = sig !== rec.sig
    rec.sig = sig
    if (m && rec.bar) { if (changed) rec.bar.refresh() } else this.settle(rec)
  }

  /** In view and a member: it has a bar. Else none, but for the bar that holds the keyboard. */
  private settle(rec: Rec): void {
    if (rec.m && rec.seen) {
      if (rec.bar) return
      const row = rec as Rec & { m: MemberRow }
      const bar = this.o.build(row, () => { if (rec.bar) this.ask(rec) })
      if (!bar) return
      rec.bar = bar
      rec.holder.replaceChildren(bar.element)
      this.ask(rec)
    } else if (!rec.m || !rec.holder.contains(document.activeElement)) this.drop(rec)
  }

  /** The place the bar asks of its row (channels.css .ch-mbar): a short row takes it back before it cuts the name, and the bar folds. */
  private ask(rec: Rec): void { rec.holder.style.setProperty('--bar-w', `${rowBarWidth(barButtons(rec.bar!.element))}px`) }

  private drop(rec: Rec): void {
    if (!rec.bar) return
    rec.bar.dispose()
    delete rec.bar
    rec.holder.replaceChildren()
  }
}
