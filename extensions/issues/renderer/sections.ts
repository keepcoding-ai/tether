// The sections of the tab, in reading: precisa de você, entregáveis, plano, seus. Each item is one row, made once and updated in
// place by the ids an event names; a row never leaves the page for a change of its own text, so the focus, the scroll and the
// folds stay where they were. The plan is the accordion of plan-view.ts, mounted in the plan's body.
//
// Seam for the gestures (4b): every row says which item it is (`data-id`), the list has ONE listener per event type (click,
// contextmenu, keydown) that finds the row by `closest`, and `fillRow` is the single place that decides what a row holds. A
// gesture adds its text link or its sign there and its case to `onClick`; nothing else here changes.
import { icon } from '../../../app/renderer/icons.ts'
import type { PlanView } from '../plan-walk.ts'
import type { IssueDocument } from '../schema.ts'
import type { PlanAccordion } from './plan-view.ts'
import { rowOf, SECTION_TITLE, type GroupView, type LayoutView, type RowView, type SectionKey, type SectionView } from './view-rules.ts'

/** What the sections ask of the plan's accordion. */
export type PlanLike = Pick<PlanAccordion, 'update' | 'reveal' | 'setVisible' | 'dispose'>

/** `s:<section>` and `g:<section>.<group>`: true = folded, false = open; what is absent is as the layout says. */
export type SectionFolds = Record<string, boolean>

/** What the gestures (acts.ts) add to the list: the row's own parts, the clicks and keys they take, the rows they keep in the page. */
export interface RowActs {
  /** The row's own parts (text links, note, open field, the box of what is yours), made or updated in place. `tab`: the Tab stop it has now. */
  mount(el: HTMLElement, view: RowView, copy: HTMLElement, tab: number): void
  tabStop(el: HTMLElement, tab: number): void
  /** A click that is not the list's own; true when it was taken. */
  click(e: Event): boolean
  /** A key; true when taken (the field's Enter and Esc, the menu key). */
  key(e: KeyboardEvent): boolean
  /** An open field or a note keeps its row in the page, even in a folded group. */
  pinned(id: string): boolean
  /** The new-item field is open: the section `yours` exists for it. */
  adding(): boolean
  /** What closes a section's body (the new-item field of `yours`). */
  tail(section: SectionKey): HTMLElement | undefined
}

/** What the gestures ask of the list. */
export interface SectionsPort {
  /** Redoes the row's own parts only. */
  refresh(id: string): void
  /** Draws the list again (rows already made are not redone). */
  relayout(): void
  /** Focuses the row; false when it is not in the page. */
  focusRow(id: string): boolean
  /** The next row that waits for the person after `from` (round the list), never `from` itself. */
  nextWaiting(from: string): string | undefined
}

export interface SectionsOptions {
  root: HTMLElement
  acts?: RowActs
  /** Where the focus goes when the row that held it left the page and no row can take it. */
  focusFallback?(): void
  /** The app's `ui.links.linkify`. */
  linkify(text: string): Node
  /** The row's sign: copy the link of the item. */
  onCopyLink(id: string): void
  /** Right click on a row, at page coordinates. */
  onMenu(id: string, at: { x: number; y: number }): void
  /** Draws the plan in the body it is given. */
  mountPlan(root: HTMLElement): PlanLike
  folds?: SectionFolds
  onFolds?(folds: SectionFolds): void
  visible?: boolean
}

interface Row { el: HTMLElement; copy: HTMLButtonElement; sig: string; view?: RowView }
interface Sec { key: SectionKey; el: HTMLElement; body: HTMLElement; head?: HTMLButtonElement; headSig: string; plan?: PlanLike }

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...children: (Node | string)[]): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  e.append(...children)
  return e
}
const btn = (className: string, label: string, ...children: (Node | string)[]): HTMLButtonElement => {
  const b = make('button', className, ...children)
  b.type = 'button'
  b.title = label
  b.setAttribute('aria-label', label)
  return b
}

/** The `data-*` of the nearest element that matches (the row, the fold line, the head). */
const dataOf = (from: HTMLElement, selector: string): DOMStringMap | undefined => (from.closest(selector) as HTMLElement | null)?.dataset

/** Makes the children of `parent` exactly `nodes`, in order, moving only what is out of place. */
function place(parent: HTMLElement, nodes: readonly HTMLElement[]): void {
  const wanted = new Set<Node>(nodes)
  for (const c of [...parent.children]) if (!wanted.has(c)) c.remove()
  nodes.forEach((n, i) => { const at = parent.children[i]; if (at !== n) parent.insertBefore(n, at ?? null) })
}

export class Sections implements SectionsPort {
  private readonly o: SectionsOptions
  private readonly rows = new Map<string, Row>()
  private readonly secs = new Map<SectionKey, Sec>()
  private readonly lines = new Map<string, HTMLElement>()
  private folds: SectionFolds
  private visible: boolean
  private last: { doc: IssueDocument; layout: LayoutView; walk: PlanView } | undefined
  /** The ids of the rows in the page, in order, and the one the Tab key stops at. */
  private order: string[] = []
  private active: string | undefined
  private hit: string | undefined
  private readonly empty = make('p', 'is-empty')
  private disposed = false
  private readonly handlers: [string, (e: Event) => void][]

  constructor(options: SectionsOptions) {
    this.o = options
    this.folds = options.folds ?? {}
    this.visible = options.visible ?? true
    this.handlers = [
      ['click', (e) => { this.onClick(e) }],
      ['contextmenu', (e) => { this.onContext(e as MouseEvent) }],
      ['keydown', (e) => { this.onKey(e as KeyboardEvent) }],
      ['focusin', (e) => { const id = dataOf(e.target as HTMLElement, '[data-id]')?.id; if (id) this.stopAt(id) }],
      ['animationend', (e) => { const t = e.target as HTMLElement; if (t.classList.contains('hit')) { t.classList.remove('hit'); this.hit = undefined } }],
    ]
    for (const [type, on] of this.handlers) options.root.addEventListener(type, on)
  }

  /** The folds as they are (what the tab saves). */
  get state(): SectionFolds { return this.folds }

  /** The rows in the page, by id (for the tests and the shell's own checks). */
  rowEl(id: string): HTMLElement | undefined { return this.rows.get(id)?.el }

  /**
   * The document as it is now. `dirty`: the ids an event changed (or `all`, the first time or after a gap). Only their rows are
   * looked at; a deliverable still to be made also follows the plan, whose rows may have moved.
   */
  update(doc: IssueDocument, layout: LayoutView, walk: PlanView, dirty: ReadonlySet<string> | 'all'): void {
    if (this.disposed) return
    this.last = { doc, layout, walk }
    this.render(dirty)
  }

  /** The tab went out of sight or came back; the plan's accordion follows. */
  setVisible(visible: boolean): void {
    this.visible = visible
    for (const s of this.secs.values()) s.plan?.setVisible(visible && !this.shut(s.key))
  }

  /** Opens the way to an item (its section, its group, the plan's milestones), scrolls to it and flashes it. False when it is not here. */
  reveal(id: string): boolean {
    const last = this.last
    if (this.disposed || !last) return false
    const found = this.where(id, last.layout)
    if (!found) return false
    let changed = false
    const open = (key: string, folded: boolean): void => { if ((this.folds[key] ?? folded) !== false) { this.folds[key] = false; changed = true } }
    if (this.shut(found.section.key)) open(`s:${found.section.key}`, false)
    if (found.group?.folded) open(this.groupKey(found.section.key, found.group), true)
    if (changed) { this.o.onFolds?.({ ...this.folds }); this.render(new Set()) }
    if (found.section.key === 'plan') return this.secs.get('plan')?.plan?.reveal(id) ?? false
    const row = this.rows.get(id)
    if (!row) return false
    if (this.hit && this.hit !== id) this.rows.get(this.hit)?.el.classList.remove('hit')
    row.el.scrollIntoView({ block: 'center' })
    row.el.classList.add('hit')
    this.hit = id
    this.stopAt(id)
    return true
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const [type, on] of this.handlers) this.o.root.removeEventListener(type, on)
    for (const s of this.secs.values()) s.plan?.dispose()
    this.o.root.replaceChildren()
    this.rows.clear()
    this.secs.clear()
    this.lines.clear()
  }

  // ---- drawing -----------------------------------------------------------------------------

  private shut(key: SectionKey): boolean { return !this.last?.layout.light && (this.folds[`s:${key}`] ?? false) }
  private groupKey(section: SectionKey, group: GroupView): string { return `g:${section}.${group.kind}` }

  private where(id: string, layout: LayoutView): { section: SectionView; group?: GroupView } | undefined {
    for (const section of layout.sections) {
      if (section.key === 'plan') { if (id[0] === 'p') return { section }; continue }
      const group = section.groups.find((g) => g.ids.includes(id))
      if (group) return { section, group }
    }
    return undefined
  }

  /** The layout, with the section `yours` there for the new-item field even when the issue has no item of the kind yet. */
  private withAdd(layout: LayoutView): LayoutView {
    if (!this.o.acts?.adding() || layout.sections.some((s) => s.key === 'yours')) return layout
    const yours: SectionView = { key: 'yours', title: SECTION_TITLE.yours, groups: [] }
    const { empty: _, ...rest } = layout
    return { ...rest, sections: [...layout.sections, yours] }
  }

  private render(dirty: ReadonlySet<string> | 'all'): void {
    const { doc, walk } = this.last!
    const layout = this.withAdd(this.last!.layout)
    const { root } = this.o
    // The row that holds the focus, and where it stood: if it leaves the page, the focus goes to a neighbour, never to nowhere.
    const held = root.contains(document.activeElement) ? dataOf(document.activeElement as HTMLElement, '[data-id]')?.id : undefined
    const before = this.order
    const planTouched = dirty !== 'all' && [...dirty].some((id) => id[0] === 'p')
    const seen = new Set<string>()
    const order: string[] = []
    root.classList.toggle('light', layout.light)
    root.classList.toggle('two', !layout.light && layout.sections.some((s) => s.key === 'yours'))

    const els: HTMLElement[] = []
    const keep = new Set<SectionKey>()
    for (const section of layout.sections) {
      keep.add(section.key)
      const sec = this.sec(section.key)
      const shut = this.shut(section.key)
      this.head(sec, section, layout.light, shut)
      sec.body.hidden = shut
      if (section.key === 'plan') {
        sec.plan ??= this.o.mountPlan(sec.body)
        sec.plan.update(walk, dirty === 'all' ? [] : [...dirty], layout.light)
        sec.plan.setVisible(this.visible && !shut)
      } else {
        const nodes: HTMLElement[] = []
        if (!shut) {
          for (const group of section.groups) {
            const open = group.folded ? this.folds[this.groupKey(section.key, group)] === false : true
            if (group.folded) nodes.push(this.line(section.key, group, open))
            if (!open && !group.ids.some((i) => this.o.acts?.pinned(i))) continue
            for (const id of group.ids) {
              // A folded group shows only the rows something is open on (a field, a note): the person reads them there.
              if (!open && !this.o.acts?.pinned(id)) continue
              const row = this.row(id, doc, walk, dirty, planTouched)
              if (!row) continue
              seen.add(id)
              order.push(id)
              nodes.push(row.el)
            }
          }
          const tail = this.o.acts?.tail(section.key)
          if (tail) nodes.push(tail)
        }
        place(sec.body, nodes)
      }
      els.push(sec.el)
    }
    for (const [key, sec] of [...this.secs]) {
      if (keep.has(key)) continue
      sec.plan?.dispose()
      this.secs.delete(key)
    }
    for (const id of [...this.rows.keys()]) if (!seen.has(id)) this.rows.delete(id)
    this.empty.textContent = layout.empty ?? ''
    place(root, layout.empty !== undefined ? [...els, this.empty] : els)
    this.order = order
    if (held !== undefined && !seen.has(held)) this.refocus(held, before, seen)
    if (this.active === undefined || !this.rows.has(this.active)) this.active = undefined
    this.stopAt(this.active ?? order[0])
  }

  private sec(key: SectionKey): Sec {
    let s = this.secs.get(key)
    if (!s) {
      const body = make('div', 'is-sb')
      const el = make('section', `is-sec ${key}`, body)
      el.dataset.sec = key
      s = { key, el, body, headSig: '' }
      this.secs.set(key, s)
    }
    return s
  }

  /** The head: only outside the light form, and redone only when what it says changed. */
  private head(sec: Sec, view: SectionView, light: boolean, shut: boolean): void {
    if (light) { sec.head?.remove(); sec.head = undefined; sec.headSig = ''; sec.el.setAttribute('aria-label', view.title); return }
    sec.el.removeAttribute('aria-label')
    const sig = JSON.stringify([view.title, view.count, view.summary, view.aside, shut])
    if (sec.head && sec.headSig === sig) return
    const head = sec.head ?? btn('is-sh', view.title)
    head.title = ''
    head.removeAttribute('title')
    head.setAttribute('aria-expanded', String(!shut))
    head.dataset.sec = view.key
    head.replaceChildren(
      icon(shut ? 'caret-right' : 'caret-down', 'is-car'), make('h3', 'is-sh-t', view.title),
      ...(view.count ? [make('span', 'is-cnt', String(view.count))] : []),
      ...(view.summary ? [make('span', 'is-sum', view.summary)] : []),
      ...(view.aside ? [make('span', 'is-as', view.aside)] : []),
    )
    if (!sec.head) { sec.head = head; sec.el.insertBefore(head, sec.body) }
    sec.headSig = sig
  }

  /** The line of a folded group ("2 respondidas: …"); the person opens it to read them. */
  private line(section: SectionKey, group: GroupView, open: boolean): HTMLElement {
    const key = this.groupKey(section, group)
    let b = this.lines.get(key)
    if (!b) {
      b = btn('is-fl', group.label ?? '')
      b.removeAttribute('title')
      b.dataset.fold = key
      this.lines.set(key, b)
    }
    const sig = `${open}|${group.label}|${group.peek}`
    if (b.dataset.sig !== sig) {
      b.dataset.sig = sig
      b.setAttribute('aria-expanded', String(open))
      b.replaceChildren(icon(open ? 'caret-down' : 'caret-right', 'is-car'), make('span', 'is-fl-l', group.label ?? ''), ...(!open && group.peek ? [make('span', 'is-fl-pk', group.peek)] : []))
    }
    return b
  }

  private row(id: string, doc: IssueDocument, walk: PlanView, dirty: ReadonlySet<string> | 'all', planTouched: boolean): Row | undefined {
    let row = this.rows.get(id)
    if (row && dirty !== 'all' && !dirty.has(id) && !(planTouched && id[0] === 'd')) return row
    const view = rowOf(doc, id, walk)
    if (!view) return undefined
    const sig = JSON.stringify(view)
    if (row?.sig === sig) return row
    if (!row) {
      const copy = btn('is-lk', 'Copiar link', icon('link'))
      copy.tabIndex = -1
      const el = make('div', 'is-it', copy)
      el.dataset.id = id
      el.tabIndex = -1
      row = { el, copy, sig }
      this.rows.set(id, row)
    }
    row.sig = sig
    this.fillRow(row, view)
    return row
  }

  /** What a row holds: the mark (CSS, no node), the text in full, and the one sign on the right. */
  private fillRow(row: Row, view: RowView): void {
    const { el, copy } = row
    row.view = view
    // What acts.ts owns in the row (`data-own`) stays where it is: a field with the focus is never taken out and put back.
    const owned = (c: ChildNode): boolean => (c as HTMLElement).dataset?.own !== undefined
    for (const c of [...el.childNodes]) if (c !== copy && !owned(c)) c.remove()
    el.dataset.k = view.kind
    el.dataset.st = view.kind === 'question' ? (view.open ? 'open' : 'answered') : view.kind === 'yours' ? (view.done ? 'done' : 'todo') : view.kind === 'plan' ? view.state : view.state
    const text = (cls: string, label: string | undefined, body: string): HTMLElement => {
      const s = make('span', cls)
      s.append(this.o.linkify(label ? `${label} ${body}` : body))
      return s
    }
    const out: Node[] = []
    switch (view.kind) {
      case 'question':
        out.push(make('b', 'is-ti', this.o.linkify(view.text)))
        if (view.why) out.push(text('is-p', undefined, view.why))
        if (view.detail) out.push(text('is-p', undefined, view.detail))
        if (view.suggestion) out.push(text('is-p', 'Sugestão:', view.suggestion))
        if (view.options.length > 0) out.push(make('span', 'is-p is-op', `Opções: ${view.options.join(' · ')}`))
        if (view.answer) out.push(text('is-p is-an', 'Resposta:', view.answer))
        break
      case 'deliverable':
        out.push(make('b', 'is-ti', this.o.linkify(view.text), ...(view.round ? [make('span', 'is-n', ` ${view.round}`)] : [])))
        if (view.note) out.push(text('is-p', undefined, view.note))
        if (view.how) out.push(text('is-p', view.howLabel, view.how))
        if (view.acts.length === 0 && view.word) out.push(make('span', 'is-w', view.word))
        break
      case 'yours':
        out.push(make('span', 'is-ti', this.o.linkify(view.text)))
        break
      case 'plan':
        out.push(make('span', 'is-ti', this.o.linkify(view.text)))
        break
    }
    const stop = [...el.childNodes].find((c) => c === copy || (owned(c) && (c as HTMLElement).dataset.own !== 'box')) ?? copy
    for (const n of out) el.insertBefore(n, stop)
    this.o.acts?.mount(el, view, copy, this.active === view.id ? 0 : -1)
  }

  // ---- the one listener of each kind -------------------------------------------------------

  private onClick(e: Event): void {
    const target = e.target as HTMLElement
    const fold = dataOf(target, '[data-fold]')?.fold
    if (fold) { this.toggle(fold, true); return }
    const head = dataOf(target, '.is-sh')?.sec
    if (head) { this.toggle(`s:${head}`, false); return }
    if (target.closest('.is-lk')) {
      const id = dataOf(target, '[data-id]')?.id
      if (id) this.o.onCopyLink(id)
      return
    }
    this.o.acts?.click(e)
  }

  private toggle(key: string, dflt: boolean): void {
    if (!this.last) return
    this.folds[key] = !(this.folds[key] ?? dflt)
    this.o.onFolds?.({ ...this.folds })
    this.render(new Set())
  }

  private onContext(e: MouseEvent): void {
    const id = dataOf(e.target as HTMLElement, '[data-id]')?.id
    if (!id) return
    e.preventDefault()
    this.o.onMenu(id, { x: e.clientX, y: e.clientY })
  }

  private onKey(e: KeyboardEvent): void {
    if (this.o.acts?.key(e)) return
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const from = dataOf(e.target as HTMLElement, '[data-id]')?.id
    if (from === undefined) return
    const next = this.order[this.order.indexOf(from) + (e.key === 'ArrowDown' ? 1 : -1)]
    if (next === undefined) return
    e.preventDefault()
    this.rows.get(next)?.el.focus({ preventScroll: false })
  }

  /** The row the Tab key stops at (its sign too): one in the whole list. */
  private stopAt(id: string | undefined): void {
    if (this.active !== undefined && this.active !== id) this.mark(this.active, -1)
    this.active = id
    if (id !== undefined) this.mark(id, 0)
  }

  private mark(id: string, tab: number): void {
    const r = this.rows.get(id)
    if (!r) return
    r.el.tabIndex = tab
    r.copy.tabIndex = tab
    this.o.acts?.tabStop(r.el, tab)
  }

  // ---- what the gestures ask of the list ---------------------------------------------------

  refresh(id: string): void {
    const r = this.rows.get(id)
    if (r?.view) this.o.acts?.mount(r.el, r.view, r.copy, this.active === id ? 0 : -1)
  }

  relayout(): void {
    if (this.last && !this.disposed) this.render(new Set())
  }

  focusRow(id: string): boolean {
    const r = this.rows.get(id)
    if (!r) return false
    r.el.focus({ preventScroll: false })
    return true
  }

  nextWaiting(from: string): string | undefined {
    const at = this.order.indexOf(from)
    for (let i = 1; i <= this.order.length; i++) {
      const id = this.order[(at + i + this.order.length) % this.order.length]
      if (id === undefined || id === from) continue
      const d = this.rows.get(id)?.el.dataset
      if ((d?.k === 'question' && d.st === 'open') || (d?.k === 'deliverable' && d.st === 'delivered')) return id
    }
    return undefined
  }

  /** The row that held the focus is gone: the nearest row that is still here takes it (after it first, then before), else the tab. */
  private refocus(held: string, before: readonly string[], seen: ReadonlySet<string>): void {
    const at = before.indexOf(held)
    const near = [...before.slice(at + 1), ...before.slice(0, Math.max(at, 0)).reverse()].find((i) => seen.has(i))
    if (near !== undefined && this.focusRow(near)) return
    this.o.focusFallback?.()
  }
}
